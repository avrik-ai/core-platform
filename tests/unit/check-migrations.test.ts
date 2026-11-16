// @vitest-environment node

import { afterEach, describe, expect, it } from "vitest";

import {
  blockingIndexBuilds,
  changedShippedMigrations,
  destructiveStatements,
  firstMigrationProblem,
  HANDOVER_TABLES,
  type Journal,
  readBase,
} from "../../scripts/check-migrations.ts";

const migration = (tag: string, sql: string) => ({ tag, sql });

describe("blockingIndexBuilds", () => {
  const earlier = [migration("0000_init", 'CREATE TABLE "core_platform"."audit_log" ("id" uuid);')];

  it("flags an index built on a table an earlier migration created", () => {
    const sql = 'CREATE INDEX "audit_x" ON "core_platform"."audit_log" ("id");';
    expect(blockingIndexBuilds(earlier, [migration("0001_index", sql)])).toEqual([
      {
        tag: "0001_index",
        statement: sql,
        reason: 'builds an index on "core_platform"."audit_log", blocking its writes until the run commits',
      },
    ]);
  });

  it("allows one marked with a reason, and indexes on tables the same change creates", () => {
    const marked =
      '-- locks: built first by docs/database.md\nCREATE INDEX "audit_x" ON "core_platform"."audit_log" ("id");';
    const fresh =
      'CREATE TABLE "core_platform"."notes" ("id" uuid);\n--> statement-breakpoint\nCREATE INDEX "notes_x" ON "core_platform"."notes" ("id");';
    expect(blockingIndexBuilds(earlier, [migration("0001_marked", marked), migration("0002_fresh", fresh)])).toEqual(
      [],
    );
  });
});

describe("destructiveStatements", () => {
  it.each([
    ['ALTER TABLE "core_platform"."apps" DROP COLUMN "description";', "removes something"],
    ['DROP TABLE "core_platform"."apps";', "removes something"],
    ['ALTER TABLE "core_platform"."apps" RENAME COLUMN "name" TO "title";', "renames something"],
    ['ALTER TABLE "core_platform"."apps" ALTER COLUMN "name" SET DATA TYPE varchar(50);', "changes a column's type"],
    [
      'ALTER TABLE "core_platform"."apps" ALTER COLUMN "description" SET NOT NULL;',
      "makes an existing column required",
    ],
    ['ALTER TABLE "core_platform"."apps" DROP CONSTRAINT "apps_name_valid";', "removes or replaces a constraint"],
    ['ALTER TABLE "core_platform"."apps" ADD CONSTRAINT "x" CHECK (true);', "adds a requirement to an existing table"],
    [
      'CREATE UNIQUE INDEX "x" ON "core_platform"."apps" ("name");',
      "adds a uniqueness requirement to an existing table",
    ],
    ['ALTER TABLE "core_platform"."apps" ADD COLUMN "region" text NOT NULL;', "adds a required column with no default"],
  ])("flags %s", (sql, reason) => {
    expect(destructiveStatements([migration("0002_change", sql)])).toEqual([
      expect.objectContaining({ tag: "0002_change", reason }),
    ]);
  });

  it.each([
    'ALTER TABLE "core_platform"."apps" ADD COLUMN "region" text;',
    'ALTER TABLE "core_platform"."apps" ADD COLUMN "region" text DEFAULT \'eu\' NOT NULL;',
    'CREATE INDEX "x" ON "core_platform"."apps" ("name");',
    'CREATE OR REPLACE FUNCTION "core_platform"."f"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;',
  ])("allows additive SQL: %s", (sql) => {
    expect(destructiveStatements([migration("0002_change", sql)])).toEqual([]);
  });

  it("allows constraints and indexes on a table created by the same change", () => {
    const sql = [
      'CREATE TABLE "core_platform"."widgets" ("id" uuid PRIMARY KEY NOT NULL, "app_id" uuid NOT NULL);',
      'ALTER TABLE "core_platform"."widgets" ADD CONSTRAINT "widgets_app_fk" FOREIGN KEY ("app_id") REFERENCES "core_platform"."apps"("id");',
      'CREATE UNIQUE INDEX "widgets_app_unique" ON "core_platform"."widgets" USING btree ("app_id");',
    ].join("\n--> statement-breakpoint\n");
    expect(destructiveStatements([migration("0002_widgets", sql)])).toEqual([]);
  });

  it("accepts a statement marked additive with a reason", () => {
    const sql = [
      "-- additive: allows a new status value",
      'ALTER TABLE "core_platform"."apps" DROP CONSTRAINT "apps_status_allowed";',
    ].join("\n");
    expect(destructiveStatements([migration("0002_status", sql)])).toEqual([]);
  });
});

describe("changedShippedMigrations", () => {
  const journal = (...tags: string[]): Journal => ({ entries: tags.map((tag, index) => ({ tag, when: index })) });
  const files = (entries: Record<string, string>) => new Map(Object.entries(entries));

  it("accepts new migrations after the shipped ones", () => {
    expect(
      changedShippedMigrations(
        { journal: journal("0000_a"), files: files({ "0000_a": "A" }) },
        { journal: journal("0000_a", "0001_b"), files: files({ "0000_a": "A", "0001_b": "B" }) },
      ),
    ).toEqual([]);
  });

  it("rejects a changed or removed shipped migration", () => {
    const base = { journal: journal("0000_a", "0001_b"), files: files({ "0000_a": "A", "0001_b": "B" }) };
    const problems = changedShippedMigrations(base, { journal: journal("0000_a"), files: files({ "0000_a": "A2" }) });
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/0000_a .*was changed/),
        expect.stringMatching(/0001_b .*was removed/),
        expect.stringMatching(/no longer starts with 0001_b/),
      ]),
    );
  });
});

describe("firstMigrationProblem", () => {
  it("requires CREATE SCHEMA IF NOT EXISTS", () => {
    const journal = { entries: [{ tag: "0000_initial", when: 0 }] };
    expect(firstMigrationProblem(journal, new Map([["0000_initial", 'CREATE SCHEMA "core_platform";']]))).toMatch(
      /IF NOT EXISTS/,
    );
    expect(
      firstMigrationProblem(journal, new Map([["0000_initial", 'CREATE SCHEMA IF NOT EXISTS "core_platform";\n']])),
    ).toBeUndefined();
  });
});

describe("readBase", () => {
  const original = process.env.CORE_PLATFORM_GIT_DIR;
  afterEach(() => {
    if (original === undefined) delete process.env.CORE_PLATFORM_GIT_DIR;
    else process.env.CORE_PLATFORM_GIT_DIR = original;
  });

  it("fails clearly instead of passing when there's no history to compare with", () => {
    process.env.CORE_PLATFORM_GIT_DIR = "/nonexistent/.git";
    expect(readBase()).toEqual({ error: expect.stringMatching(/CORE_PLATFORM_GIT_DIR/) });
  });
});

describe("handover statements (feature 012)", () => {
  const handover = (sql: string) =>
    destructiveStatements([{ tag: "0021_editions", sql: `-- handover: moves them\n${sql}` }]);

  it("accepts moving or dropping only the eleven tables and their guards", () => {
    expect(
      handover(
        "DO $$ DECLARE moved text[] := ARRAY['org_domains', 'scim_users']; BEGIN EXECUTE format('DROP TABLE core_platform.%I', 'x'); END $$;",
      ),
    ).toEqual([]);
    expect(handover('DROP FUNCTION IF EXISTS "core_platform"."reject_domain_in_use"();')).toEqual([]);
    expect(
      handover('DROP TRIGGER IF EXISTS "sso_providers_check_domains" ON "core_platform"."sso_providers";'),
    ).toEqual([]);
  });

  it("refuses anything else marked as a handover", () => {
    expect(handover("DO $$ DECLARE moved text[] := ARRAY['users']; BEGIN END $$;")[0]?.reason).toMatch(
      /hands over users/,
    );
    expect(handover('DROP TABLE "core_platform"."orgs";')[0]?.reason).toMatch(/removes orgs/);
    expect(handover("DO $$ BEGIN END $$;")[0]?.reason).toMatch(/must list the tables/);
    expect(HANDOVER_TABLES).toHaveLength(11);
  });
});
