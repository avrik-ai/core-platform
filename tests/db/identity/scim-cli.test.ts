/**
 * `core-platform scim reconcile` and `scim release`. Each shows what it would change and changes nothing until `--yes`.
 * Reconcile brings an org's members and teams back in line with its SCIM directory. Release ends SCIM for an org: its
 * tokens stop working, and its people and teams keep their access and can be changed in the console again.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key.ts";
import { migratedDatabase } from "../helpers.ts";
import { API, ssoHarness } from "./harness.ts";
import { scimOrg } from "./scim-org.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(mkdtempSync(join(tmpdir(), "core-platform-scim-cli-")), "cli.mjs");

describe("core-platform scim", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  // The command as it's published, in a process of its own, with no auth secret: it connects its own services.
  beforeAll(() => {
    execFileSync("node", ["scripts/build-cli.ts", "--outfile", cli], { stdio: "pipe" });
  }, 120_000);

  function run(args: string[]) {
    const { CORE_PLATFORM_AUTH_SECRET: _, ...env } = process.env;
    const result = spawnSync("node", [cli, ...args], {
      encoding: "utf8",
      env: { ...env, DATABASE_URL: database().url, CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY },
    });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  const memberCount = async (orgId: string) =>
    Number(
      (
        await database().query<{ n: string }>(
          "select count(*) as n from core_platform.org_members where org_id = $1 and managed_by is not null",
          [orgId],
        )
      )[0]?.n,
    );

  it("prints the changes a drifted org needs, makes them with --yes, and then finds none", async () => {
    const org = await scimOrg(harness);
    const ana = await org.client.createUser(org.mail("ana"));
    await org.client.createUser(org.mail("bo"));
    await org.client.createGroup("Support", [String(ana.body.id)]);
    // Drift: Ana's membership was deleted outside SCIM, so her team membership went with it.
    await database().query(
      `delete from core_platform.org_members where org_id = $1
       and user_id = (select id from core_platform.users where email = $2)`,
      [org.orgId, org.mail("ana")],
    );
    expect(await memberCount(org.orgId)).toBe(1);

    const dry = run(["scim", "reconcile", "--org", org.slug]);
    expect(dry.code, dry.output).toBe(0);
    expect(dry.output).toContain(`add member ${org.mail("ana")}`);
    expect(dry.output).toContain('update team "Support" with 1 member(s)');
    expect(dry.output).toContain("Run again with --yes");
    expect(await memberCount(org.orgId)).toBe(1);

    const applied = run(["scim", "reconcile", "--org", org.slug, "--yes", "--json"]);
    expect(applied.code, applied.output).toBe(0);
    expect(JSON.parse(applied.output)).toMatchObject({ org: org.slug, applied: true });
    expect(await memberCount(org.orgId)).toBe(2);
    const team = await database().query<{ email: string }>(
      `select u.email from core_platform.team_members m join core_platform.users u on u.id = m.user_id
       join core_platform.team_scim_links l on l.team_id = m.team_id where l.scim_token_id = $1`,
      [org.tokenId],
    );
    expect(team).toEqual([{ email: org.mail("ana") }]);

    const after = run(["scim", "reconcile", "--org", org.slug]);
    expect(after.output).toContain("match the SCIM directory");
  });

  it("releases an org's people and teams, who keep their access, and revokes its tokens", async () => {
    const org = await scimOrg(harness);
    const other = await scimOrg(harness);
    await other.client.createUser(other.mail("cy"));
    const ana = await org.client.createUser(org.mail("ana"));
    await org.client.createGroup("Support", [String(ana.body.id)]);
    const members = () =>
      database().query<{ email: string; managed_by: string | null }>(
        `select u.email, m.managed_by from core_platform.org_members m join core_platform.users u on u.id = m.user_id
         where m.org_id = $1 and u.email = $2`,
        [org.orgId, org.mail("ana")],
      );
    const teams = () =>
      database().query<{ name: string; managed_by: string | null; members: number }>(
        `select t.name, t.managed_by, (select count(*)::int from core_platform.team_members m where m.team_id = t.id) as members
         from core_platform.teams t where t.org_id = $1 and t.removed_at is null`,
        [org.orgId],
      );
    const managedBy = `identity:${org.tokenId}`;

    const dry = run(["scim", "release", "--org", org.slug]);
    expect(dry.code, dry.output).toBe(0);
    expect(dry.output).toContain("1 member(s) and 1 team(s)");
    expect(dry.output).toContain("Run again with --yes");
    expect(await members()).toEqual([{ email: org.mail("ana"), managed_by: managedBy }]);
    expect((await org.client.call("GET", "/Users")).status).toBe(200);

    const applied = run(["scim", "release", "--org", org.slug, "--yes"]);
    expect(applied.code, applied.output).toBe(0);
    expect(applied.output).toContain('revoked token "Okta"');
    expect(await members()).toEqual([{ email: org.mail("ana"), managed_by: null }]);
    expect(await teams()).toEqual([{ name: "Support", managed_by: null, members: 1 }]);
    expect((await org.client.call("GET", "/Users")).status).toBe(401);
    expect(
      await database().query(
        `select actor_type, resource_id from core_platform.audit_log
         where org_id = $1 and action = 'platform:scim:token-revoked'`,
        [org.orgId],
      ),
    ).toEqual([{ actor_type: "system", resource_id: org.tokenId }]);

    // Another org's SCIM is untouched, and there's nothing left to release here.
    expect((await other.client.call("GET", "/Users")).status).toBe(200);
    expect(run(["scim", "release", "--org", org.slug]).output).toContain("SCIM manages nothing here");
  });

  it("finishes a release that stopped after revoking the token", async () => {
    const org = await scimOrg(harness);
    await org.client.createUser(org.mail("ana"));
    expect((await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`)).status).toBe(204);
    await database().query(
      `update core_platform.org_members set managed_by = $2
       where org_id = $1 and user_id = (select id from core_platform.users where email = $3)`,
      [org.orgId, `identity:${org.tokenId}`, org.mail("ana")],
    );
    expect(run(["scim", "release", "--org", org.slug, "--yes"]).output).toContain("Released 1 member(s)");
    expect(await memberCount(org.orgId)).toBe(0);
  });

  it("exits 7 for an unknown org, and 2 for arguments it can't use", async () => {
    expect(run(["scim", "reconcile", "--org", "no-such-org"]).code).toBe(7);
    const missing = run(["scim", "release"]);
    expect(missing.code).toBe(2);
    expect(missing.output).toContain("scim release needs --org");
    expect(run(["scim", "release", "--org"]).code).toBe(2);
    expect(run(["scim", "release", "--org", "a", "--force"]).code).toBe(2);
    expect(run(["scim", "other", "--org", "a"]).code).toBe(2);
  });
});
