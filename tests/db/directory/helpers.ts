/**
 * Helpers for feature 005's integration tests (task T002): a directory on a migrated test database, identities and
 * Access objects for people, the invitation link from a sent email, identity-provider-managed records, and a mailer
 * that fails on demand.
 */
import { newId } from "../../../src/db/ids.ts";
import type { RequestIdentity } from "../../../src/server/auth/identity.ts";
import type { Mailer, MailMessage } from "../../../src/server/auth/mailer.ts";
import { type CorePlatformAuthz, createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import type { ModuleAuthorization } from "../../../src/server/authz/declarations.ts";
import {
  type CorePlatformDirectory,
  type CorePlatformDirectoryOptions,
  createCorePlatformDirectory,
} from "../../../src/server/directory/create-directory.ts";
import { demoApp, demoModule, paidApp, paidModule } from "../../auth-app/lib/demo-module.ts";
import { testKindsExtension } from "../../extensions/test-extension.ts";
import { createTestAuth, memoryMailer, type SentMail } from "../auth/helpers.ts";
import { asUser, userIdentity } from "../authz/helpers.ts";
import { factories } from "../factories.ts";
import type { TestDatabase } from "../helpers.ts";

export { asUser, builtInRole, project, worlds } from "../authz/helpers.ts";

/** A memory mailer whose next sends can be made to fail. */
export function failingMailer() {
  const inner = memoryMailer();
  let failures = 0;
  const mailer: Mailer & {
    sent: SentMail[];
    failNext(count?: number): void;
    lastTo(to: string): SentMail | undefined;
  } = {
    sent: inner.sent,
    lastTo: inner.lastTo,
    failNext(count = 1) {
      failures = count;
    },
    async send(message: MailMessage) {
      if (failures > 0) {
        failures--;
        throw new Error("Simulated mail failure");
      }
      await inner.send(message);
    },
  };
  return mailer;
}

export type TestDirectory = {
  directory: CorePlatformDirectory;
  authz: CorePlatformAuthz;
  mail: ReturnType<typeof failingMailer>;
};

export function createTestDirectory(
  database: TestDatabase,
  options: CorePlatformDirectoryOptions = {},
  authOptions: { selfSignUp?: boolean } = {},
  /** More authorization declarations, such as feature 011's test module with events. */
  extraModules: ModuleAuthorization[] = [],
): TestDirectory {
  const mail = failingMailer();
  const { auth } = createTestAuth(database, { mailer: mail, extensions: [testKindsExtension], ...authOptions });
  const authz = createCorePlatformAuthz(auth, { modules: [demoModule, paidModule, ...extraModules] });
  const directory = createCorePlatformDirectory(authz, { modules: [demoApp, paidApp], ...options });
  return { directory, authz, mail };
}

/** A person's identity in an org, as a session. */
export function identityFor(user: Record<string, unknown>, orgId: unknown, via: RequestIdentity["via"] = "session") {
  return userIdentity(user, orgId, { via });
}

/** A person's identity with no current org, as after sign-in. */
export function sessionFor(user: Record<string, unknown>): RequestIdentity {
  return { ...userIdentity(user, "00000000-0000-0000-0000-000000000000"), orgId: null };
}

export const accessFor = (setup: TestDirectory, user: Record<string, unknown>, orgId: unknown) =>
  asUser(setup.authz, user, orgId);

/** The token in the last invitation sent to this address. */
export function inviteToken(mail: TestDirectory["mail"], to: string): string {
  const message = mail.lastTo(to);
  const link = message?.links.find((value) => value.includes("/invite/"));
  if (!link) throw new Error(`No invitation email to ${to}`);
  return decodeURIComponent(new URL(link).pathname.split("/").at(-1) ?? "");
}

/** Marks members and teams as managed by a provisioning connection (feature 012, research R6). */
export async function scimManage(
  database: () => TestDatabase,
  orgId: unknown,
  input: { users?: unknown[]; teams?: unknown[] },
) {
  const connection = `testext:conn-${newId().slice(-12)}`;
  for (const userId of input.users ?? []) {
    await database().query("update core_platform.org_members set managed_by = $1 where org_id = $2 and user_id = $3", [
      connection,
      orgId,
      userId,
    ]);
  }
  for (const teamId of input.teams ?? []) {
    await database().query("update core_platform.teams set managed_by = $1 where id = $2", [connection, teamId]);
  }
  return { id: connection };
}

export async function auditActions(database: () => TestDatabase, orgId: unknown): Promise<string[]> {
  const rows = await database().query<{ action: string }>(
    "select action from core_platform.audit_log where org_id = $1 and kind = 'admin_change' order by id",
    [orgId],
  );
  return rows.map((row) => row.action);
}
