/**
 * Helpers for feature 008's audit tests: an audit object on a migrated test database, an org with Apps and people
 * holding the roles the tests need, audit rows seeded at given times, list-page records, and a CSV reader.
 */
import { newId } from "../../../src/db/ids.ts";
import { type CorePlatformAudit, createCorePlatformAudit } from "../../../src/server/audit/create-audit.ts";
import { type AuditInternals, auditInternalsOf } from "../../../src/server/audit/internals.ts";
import { CorePlatformAdminError, createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import type { Access } from "../../../src/server/authz/access.ts";
import type { ModuleAuthorization } from "../../../src/server/authz/declarations.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { asUser, builtInRole, createTestDirectory, type TestDirectory, worlds } from "../directory/helpers.ts";
import type { TestDatabase } from "../helpers.ts";

export { builtInRole } from "../directory/helpers.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export type TestAudit = TestDirectory & { audit: CorePlatformAudit; internals: AuditInternals };

export function createTestAudit(database: TestDatabase, modules: ModuleAuthorization[] = []): TestAudit {
  const setup = createTestDirectory(database, {}, {}, modules);
  const audit = createCorePlatformAudit(setup.directory);
  return { ...setup, audit, internals: auditInternalsOf(audit) };
}

/** Resolves to a refusal's code, or "ok". */
export async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
}

/** A window that ends an hour ago, so the reads' own decision records stay out of the results. */
export const pastWeek = (hours = 1, days = 7) => ({
  from: new Date(Date.now() - days * DAY).toISOString(),
  to: new Date(Date.now() - hours * HOUR).toISOString(),
});

export type SeedRow = {
  at?: Date;
  org?: unknown;
  app?: unknown;
  kind?: "authorization" | "admin_change" | "authentication" | "module_event";
  /** Feature 011: required for module events. */
  module?: string;
  actorType?: "user" | "service_account" | "system";
  actorId?: unknown;
  actorLabel?: string | null;
  action?: string;
  resourceType?: string | null;
  resourceId?: string | null;
  decision?: "allow" | "deny" | null;
  policies?: string[];
  source?: string;
  details?: Record<string, unknown>;
};

/** Inserts audit rows directly, at the times given (default: 2 hours ago). Returns their ids, in order. */
export async function seed(database: () => TestDatabase, rows: SeedRow[]): Promise<string[]> {
  const ids: string[] = [];
  for (const row of rows) {
    const id = newId();
    const kind = row.kind ?? (row.decision ? "authorization" : "admin_change");
    const actorType = row.actorType ?? (row.actorId ? "user" : "system");
    await database().query(
      `insert into core_platform.audit_log
         (id, at, org_id, app_id, kind, actor_type, actor_id, actor_label, action, resource_type, resource_id, decision,
          determining_policies, source, details, module)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        id,
        row.at ?? new Date(Date.now() - 2 * HOUR),
        row.org ?? null,
        row.app ?? null,
        kind,
        actorType,
        actorType === "system" ? null : (row.actorId ?? null),
        row.actorLabel ?? null,
        row.action ?? "platform:test:changed",
        row.resourceType ?? null,
        row.resourceId ?? null,
        kind === "authorization" ? (row.decision ?? "allow") : null,
        JSON.stringify(row.policies ?? []),
        row.source ?? "console",
        JSON.stringify(row.details ?? {}),
        kind === "module_event" ? (row.module ?? row.action?.split(":")[0] ?? null) : null,
      ],
    );
    ids.push(id);
  }
  return ids;
}

export type Item = { action: string; resourceType: string; resourceId: string; allowed: boolean; policies?: string[] };

/** A list-page record, as feature 004's Access.filter writes it. */
export const listPage = (row: SeedRow & { items: Item[] }): SeedRow => ({
  ...row,
  kind: "authorization",
  action: row.action ?? "demo:project:read",
  decision: row.items.every((item) => item.allowed) ? "allow" : "deny",
  details: {
    ...row.details,
    items: row.items.map((item) => ({ ...item, policies: item.policies ?? [] })),
  },
});

/** An org with two Apps (Sales and Marketing), its Org Owner, and a function to add members with roles. */
export function auditWorlds(database: () => TestDatabase, setup: () => TestAudit) {
  const { make, world, assign } = worlds(database);
  return {
    make,
    assign,
    async org() {
      const { org, user, appA: sales, appB: marketing } = await world();
      await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
      const member = async (roles: { role: string; app?: unknown }[] = []) => {
        const person = await make.user();
        await make.orgMember(org.id, person.id);
        for (const entry of roles) {
          await assign({ org: org.id, role: builtInRole(entry.role), user: person.id, app: entry.app });
        }
        return person;
      };
      const as = (person: Record<string, unknown>, appId?: unknown): Access =>
        asUser(setup().authz, person, org.id, appId ? { appId: String(appId) } : {});
      return { org, owner: user, sales, marketing, member, as, ownerAccess: as(user) };
    },
  };
}

export async function tokenFor(setup: TestAudit, userId: unknown, orgId: unknown): Promise<string> {
  const created = await createPersonalToken(
    { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
    {
      userId: String(userId),
      orgId: String(orgId),
      name: `Test ${newId().slice(-6)}`,
      expiresAt: new Date(Date.now() + DAY),
      viaSsoSession: false,
    },
  );
  return created.token;
}

/** Reads a whole stream as text, keeping a byte order mark. */
export async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await new Response(stream).arrayBuffer());
}

/** Parses RFC 4180 CSV, every field quoted or not. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
