/**
 * Connecting accounts (US1; FR-001 to FR-007, FR-020): a connection gets its own external ID and a template; the
 * admin pastes the role ARN, and the platform reaches the account through it before connecting. Managing needs
 * platform:cloudaccount:manage for the whole org (FR-001a).
 */
import "server-only";

import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { cloudAccounts } from "../../db/schema/apps";
import { cloudAccountApps, cloudConnections } from "../../db/schema/cloud";
import { CLOUD_ACCOUNT_LIMIT, CLOUD_PENDING_LIMIT } from "../../db/schema/constants";
import { CorePlatformAdminError } from "../auth/admin";
import type { Access } from "../authz/access";
import { lockOrg } from "../authz/grants";
import { actorOfIdentity, parse, recordChange } from "../directory/common";
import { describeError } from "../shared/log-error";
import { type CheckResult, recordCheck } from "./checks";
import {
  type CloudAccountSummary,
  type CloudConnectionRow,
  type CloudConnectionSummary,
  checkRegions,
  connectionSummaries,
  entitledCloudModules,
  invalid,
  isExpired,
  isUniqueViolation,
  limit,
  liveApps,
  liveOrg,
  modulesForScope,
  nameInput,
  notFound,
  permissionsOf,
  regionInput,
  regionsInput,
  requireManage,
  scopeInput,
  summaries,
  taken,
  templateModulesOf,
} from "./common";
import { CloudConnectionError } from "./errors";
import { type CloudInternals, cloudOfAccess } from "./internals";
import { isAccountNumber, newExternalId, parseRoleArn } from "./providers/aws-policies";
import { quickCreateUrl, setupInstructions, type TemplateGrant } from "./providers/aws-template";
import type { ProviderImplementation } from "./providers/provider";

const CONNECTION_DAYS = 7;

export type CloudConnectionSetup = CloudConnectionSummary & {
  externalId: string;
  template: { body: string; fileName: string; sha256: string };
  /** CloudFormation quick-create link, when templates are published (research R15). */
  oneClickUrl: string | null;
  grants: TemplateGrant[];
  instructions: string[];
};

const orgOf = (access: Access) => {
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  return orgId;
};

function providerOf(internals: CloudInternals): ProviderImplementation {
  if (!internals.provider) {
    throw new CorePlatformAdminError(
      "provider-not-configured",
      "This installation isn't set up to connect AWS accounts. Ask its operator to configure it (docs/cloud.md).",
    );
  }
  return internals.provider;
}

const userOf = (access: Access) => {
  if (access.identity.principal.type !== "user") throw notFound();
  return access.identity.principal.userId;
};

const stackName = (name: string) =>
  `avrik-${
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100) || "account"
  }`;

/** The setup a pending connection shows: template, link, grants and steps (FR-002). */
async function setupFor(internals: CloudInternals, connection: CloudConnectionRow): Promise<CloudConnectionSetup> {
  const provider = providerOf(internals);
  const modules = [...internals.modules.values()].filter((module) => connection.templateModules.includes(module.id));
  const template = provider.template(templateModulesOf(modules));
  let oneClickUrl: string | null = null;
  if (provider.oneClick) {
    try {
      const templateUrl = await provider.publishTemplate(template);
      oneClickUrl = quickCreateUrl({
        partition: provider.partition,
        region: connection.defaultRegion ?? provider.consoleRegion,
        templateUrl,
        stackName: stackName(connection.name),
        externalId: connection.roleExternalId,
      });
    } catch (error) {
      console.error("[core-platform] publishing a cloud template failed", describeError(error));
    }
  }
  const [summary] = await connectionSummaries(internals.db, [connection]);
  return {
    ...(summary as CloudConnectionSummary),
    externalId: connection.roleExternalId,
    template: { body: template.body, fileName: template.fileName, sha256: template.sha256 },
    oneClickUrl,
    grants: template.grants,
    instructions: setupInstructions(oneClickUrl !== null),
  };
}

const startInput = z.object({
  provider: z.literal("aws", "Only AWS can be connected for now."),
  name: nameInput,
  expectedAccountId: z
    .string()
    .trim()
    .refine(isAccountNumber, "An AWS account number has 12 digits.")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  scope: scopeInput,
  defaultRegion: regionInput.optional().nullable(),
  allowedRegions: regionsInput.optional(),
  templateModules: z.array(z.string().max(64)).max(100).optional(),
  accountId: z.uuid().optional(),
});

async function pendingCount(db: CorePlatformDatabase, orgId: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(cloudConnections)
    .where(
      and(
        eq(cloudConnections.orgId, orgId),
        eq(cloudConnections.status, "pending"),
        gt(cloudConnections.expiresAt, new Date()),
      ),
    );
  return row?.count ?? 0;
}

async function nameTaken(db: CorePlatformDatabase, orgId: string, name: string, except?: string) {
  const rows = await db
    .select({ id: cloudAccounts.id })
    .from(cloudAccounts)
    .where(
      and(
        eq(cloudAccounts.orgId, orgId),
        ne(cloudAccounts.status, "disconnected"),
        sql`lower(${cloudAccounts.name}) = lower(${name})`,
        except ? ne(cloudAccounts.id, except) : undefined,
      ),
    );
  return rows.length > 0;
}

/** Starts a connection with its own external ID (FR-001 to FR-003), or reconnects a disconnected account (FR-020). */
export async function startCloudConnection(
  access: Access,
  input: z.input<typeof startInput>,
): Promise<CloudConnectionSetup> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  const createdBy = userOf(access);
  providerOf(internals);
  const data = parse(startInput, input);
  const org = await liveOrg(internals.db, orgId);
  if (!org) throw notFound();
  const appIds = data.scope.kind === "apps" ? [...new Set(data.scope.appIds)] : [];
  if (appIds.length && (await liveApps(internals.db, orgId, appIds)).length !== appIds.length) {
    throw invalid("Choose Apps from this org.");
  }
  const defaultRegion = data.defaultRegion === undefined ? org.cloudDefaultRegion : data.defaultRegion;
  const allowedRegions = data.allowedRegions ?? [];
  checkRegions(defaultRegion, allowedRegions);
  const templateModules =
    data.templateModules ??
    org.cloudTemplateModules ??
    (await entitledCloudModules(internals, orgId)).map((module) => module.id);
  for (const id of templateModules) {
    if (!internals.modules.has(id)) throw invalid(`There's no module called ${id} that uses cloud accounts.`);
  }
  const connection = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    if (data.accountId) {
      const [account] = await db
        .select()
        .from(cloudAccounts)
        .where(and(eq(cloudAccounts.id, data.accountId), eq(cloudAccounts.orgId, orgId)));
      if (!account) throw notFound();
      if (account.status !== "disconnected") throw invalid("Only a disconnected account can be reconnected.");
    }
    if (await nameTaken(db, orgId, data.name)) throw taken(`Another cloud account in this org is called ${data.name}.`);
    if ((await pendingCount(db, orgId)) >= CLOUD_PENDING_LIMIT) {
      throw limit(`An org can have at most ${CLOUD_PENDING_LIMIT} unfinished connections. Finish or delete one first.`);
    }
    const [row] = await db
      .insert(cloudConnections)
      .values({
        orgId,
        accountId: data.accountId ?? null,
        provider: "aws",
        name: data.name,
        expectedExternalId: data.expectedAccountId ?? null,
        scope: data.scope.kind,
        appIds,
        defaultRegion: defaultRegion ?? null,
        allowedRegions,
        roleExternalId: newExternalId(),
        templateModules: [...new Set(templateModules)].sort(),
        expiresAt: new Date(Date.now() + CONNECTION_DAYS * 86_400_000),
        createdBy,
      })
      .returning();
    if (!row) throw new Error("The connection wasn't stored");
    await recordChange(db, {
      action: "cloudaccount.connection_started",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::CloudConnection",
      resourceId: row.id,
      details: {
        name: row.name,
        scope: row.scope,
        apps: row.appIds,
        expectedAccount: row.expectedExternalId,
        externalId: row.roleExternalId,
        reconnect: row.accountId,
      },
    });
    return row;
  });
  return setupFor(internals, connection);
}

async function connectionFor(internals: CloudInternals, orgId: string, id: string, lock?: CorePlatformDatabase) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const db = lock ?? internals.db;
  const query = db
    .select()
    .from(cloudConnections)
    .where(and(eq(cloudConnections.id, id), eq(cloudConnections.orgId, orgId)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

/** A pending connection's setup again, for managers. */
export async function getCloudConnection(
  access: Access,
  input: { connectionId: string },
): Promise<CloudConnectionSetup> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const connection = await connectionFor(internals, orgOf(access), String(input.connectionId));
  if (!connection) throw notFound();
  return setupFor(internals, connection);
}

/** The template file for a connection (contracts/http.md). */
export async function cloudConnectionTemplate(access: Access, input: { connectionId: string }) {
  const setup = await getCloudConnection(access, input);
  return setup.template;
}

const completeInput = z.object({
  connectionId: z.string(),
  roleArn: z.string().trim().min(1, "Paste the role ARN.").max(2048),
  confirmAccountId: z.string().trim().optional(),
});

async function failed(
  internals: CloudInternals,
  access: Access,
  connection: CloudConnectionRow,
  error: CloudConnectionError,
): Promise<never> {
  const at = new Date().toISOString();
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await db
      .update(cloudConnections)
      .set({ lastError: { code: error.code, message: error.message, at } })
      .where(eq(cloudConnections.id, connection.id));
    await recordChange(db, {
      action: "cloudaccount.connection_failed",
      orgId: connection.orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::CloudConnection",
      resourceId: connection.id,
      details: { code: error.code },
    });
  });
  throw error;
}

/**
 * Completes a connection (FR-004): the role must be well formed, in the expected account, not already connected in the
 * org, and reachable with the external ID. Then the account is connected, or the disconnected one reconnected.
 */
export async function completeCloudConnection(
  access: Access,
  input: z.input<typeof completeInput>,
): Promise<CloudAccountSummary> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  const userId = userOf(access);
  const provider = providerOf(internals);
  const data = parse(completeInput, input);
  const connection = await connectionFor(internals, orgId, data.connectionId);
  if (!connection || connection.status === "cancelled") throw notFound();
  if (connection.status === "completed") throw invalid("This connection is already complete.");
  if (isExpired(connection)) throw invalid("This connection expired. Restart it to get a new external ID.");
  if (!(await liveOrg(internals.db, orgId))) throw notFound();

  const role = parseRoleArn(data.roleArn, provider.partition);
  if (!role) {
    return failed(
      internals,
      access,
      connection,
      new CloudConnectionError(
        "malformed_role",
        "That isn't a role ARN. It looks like arn:aws:iam::111111111111:role/avrik-access, from the stack's Outputs tab.",
      ),
    );
  }
  const expected = connection.expectedExternalId;
  if (expected && role.accountId !== expected) {
    return failed(
      internals,
      access,
      connection,
      new CloudConnectionError("wrong_account", `This role is in AWS account ${role.accountId}, not ${expected}.`, {
        reachedAccountId: role.accountId,
      }),
    );
  }
  const existing = async (db: CorePlatformDatabase, accountNumber: string) => {
    const [row] = await db
      .select()
      .from(cloudAccounts)
      .where(
        and(
          eq(cloudAccounts.orgId, orgId),
          eq(cloudAccounts.provider, "aws"),
          eq(cloudAccounts.externalId, accountNumber),
        ),
      );
    return row;
  };
  const duplicate = (name: string) =>
    new CloudConnectionError("already_connected", `This AWS account is already connected in this org as ${name}.`, {
      existingName: name,
    });
  const before = await existing(internals.db, role.accountId);
  if (before && before.status !== "disconnected") return failed(internals, access, connection, duplicate(before.name));

  const verified = await provider.verify({
    roleArn: role.arn,
    externalId: connection.roleExternalId,
    defaultRegion: connection.defaultRegion,
  });
  if (verified.outcome !== "ok") {
    return failed(internals, access, connection, new CloudConnectionError(verified.outcome, verified.reason));
  }
  if (expected && verified.accountId !== expected) {
    return failed(
      internals,
      access,
      connection,
      new CloudConnectionError(
        "wrong_account",
        `This role reaches AWS account ${verified.accountId}, not ${expected}.`,
        {
          reachedAccountId: verified.accountId,
        },
      ),
    );
  }
  if (!expected && data.confirmAccountId !== verified.accountId) {
    // No account was named, so the admin confirms the one the role reached before it's connected (edge case).
    throw new CloudConnectionError(
      "confirm_account",
      `This role reaches AWS account ${verified.accountId}. Confirm it's the account you meant to connect.`,
      { reachedAccountId: verified.accountId },
    );
  }

  const modules = await modulesForScope(internals, orgId, connection.scope, connection.appIds);
  const started = Date.now();
  const missing = await provider.checkPermissions({
    roleArn: role.arn,
    externalId: connection.roleExternalId,
    permissions: permissionsOf(modules),
  });
  const warnings = [...verified.warnings, ...missing];
  const checked: CheckResult = {
    outcome: warnings.length > 0 ? "ok_with_warnings" : "ok",
    reachedAccount: verified.accountId,
    reason: null,
    warnings,
    durationMs: Date.now() - started,
  };
  const accountId = await internals.db
    .transaction(async (tx) => {
      const db = tx as unknown as CorePlatformDatabase;
      await lockOrg(db, orgId);
      const current = await connectionFor(internals, orgId, connection.id, db);
      if (!current || current.status !== "pending") throw invalid("This connection changed. Reload, then try again.");
      const target = await existing(db, verified.accountId);
      if (target && target.status !== "disconnected") throw duplicate(target.name);
      const [counted] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(cloudAccounts)
        .where(and(eq(cloudAccounts.orgId, orgId), inArray(cloudAccounts.status, ["connected", "error"])));
      if ((counted?.count ?? 0) >= CLOUD_ACCOUNT_LIMIT) {
        throw limit(`An org can have at most ${CLOUD_ACCOUNT_LIMIT} cloud accounts. Disconnect one first.`);
      }
      if (await nameTaken(db, orgId, current.name, target?.id)) {
        throw taken(`Another cloud account in this org is called ${current.name}.`);
      }
      const apps = await liveApps(db, orgId, current.appIds);
      if (current.scope === "apps" && apps.length === 0) {
        throw invalid("Every App this connection was for has been removed. Restart it with other Apps.");
      }
      const now = new Date();
      const values = {
        name: current.name,
        scope: current.scope,
        appId: null,
        defaultRegion: current.defaultRegion,
        allowedRegions: current.allowedRegions,
        credentialRef: `connection:${current.id}`,
        status: "connected" as const,
        statusReason: null,
        failingSince: null,
        connectedBy: userId,
        connectedAt: now,
        simulated: provider.simulated,
        disconnectedAt: null,
        disconnectedBy: null,
      };
      let accountRow: { id: string } | undefined;
      try {
        [accountRow] = target
          ? await db.update(cloudAccounts).set(values).where(eq(cloudAccounts.id, target.id)).returning()
          : await db
              .insert(cloudAccounts)
              .values({ ...values, orgId, provider: "aws", externalId: verified.accountId })
              .returning();
      } catch (error) {
        if (isUniqueViolation(error)) throw taken(`Another cloud account in this org is called ${current.name}.`);
        throw error;
      }
      if (!accountRow) throw new Error("The cloud account wasn't stored");
      await db.delete(cloudAccountApps).where(eq(cloudAccountApps.accountId, accountRow.id));
      if (current.scope === "apps") {
        await db
          .insert(cloudAccountApps)
          .values(apps.map((app) => ({ accountId: accountRow.id, appId: app.id, orgId })));
      }
      await db
        .update(cloudConnections)
        .set({ status: "completed", accountId: accountRow.id, roleRef: role.arn, completedAt: now, lastError: null })
        .where(eq(cloudConnections.id, current.id));
      await recordChange(db, {
        action: "cloudaccount.connected",
        orgId,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::CloudAccount",
        resourceId: accountRow.id,
        details: {
          connection: current.id,
          providerAccount: verified.accountId,
          roleArn: role.arn,
          reconnect: Boolean(target),
        },
      });
      return accountRow.id;
    })
    .catch((error) => {
      if (error instanceof CloudConnectionError) return failed(internals, access, connection, error);
      throw error;
    });
  await recordCheck(internals, accountId, checked, {
    trigger: "connect",
    checkedBy: userId,
    actor: actorOfIdentity(access.identity),
  });
  const [account] = await internals.db.select().from(cloudAccounts).where(eq(cloudAccounts.id, accountId));
  const [summary] = await summaries(internals.db, account ? [account] : []);
  if (!summary) throw notFound();
  return summary;
}

/** A new pending connection with a new external ID, in place of an unfinished one (FR-005). */
export async function restartCloudConnection(access: Access, input: { connectionId: string }) {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  const createdBy = userOf(access);
  providerOf(internals);
  const next = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const connection = await connectionFor(internals, orgId, String(input.connectionId), db);
    if (!connection || connection.status !== "pending") throw notFound();
    await db.update(cloudConnections).set({ status: "cancelled" }).where(eq(cloudConnections.id, connection.id));
    if ((await pendingCount(db, orgId)) >= CLOUD_PENDING_LIMIT) {
      throw limit(`An org can have at most ${CLOUD_PENDING_LIMIT} unfinished connections. Finish or delete one first.`);
    }
    const [row] = await db
      .insert(cloudConnections)
      .values({
        orgId,
        accountId: connection.accountId,
        provider: connection.provider,
        name: connection.name,
        expectedExternalId: connection.expectedExternalId,
        scope: connection.scope,
        appIds: connection.appIds,
        defaultRegion: connection.defaultRegion,
        allowedRegions: connection.allowedRegions,
        roleExternalId: newExternalId(),
        templateModules: connection.templateModules,
        expiresAt: new Date(Date.now() + CONNECTION_DAYS * 86_400_000),
        createdBy,
      })
      .returning();
    if (!row) throw new Error("The connection wasn't stored");
    await recordChange(db, {
      action: "cloudaccount.connection_started",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::CloudConnection",
      resourceId: row.id,
      details: { name: row.name, restartOf: connection.id, externalId: row.roleExternalId },
    });
    return row;
  });
  return setupFor(internals, next);
}

/** Deletes a pending or expired connection. */
export async function deleteCloudConnection(access: Access, input: { connectionId: string }): Promise<void> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const connection = await connectionFor(internals, orgId, String(input.connectionId), db);
    if (!connection || connection.status !== "pending") throw notFound();
    await db.update(cloudConnections).set({ status: "cancelled" }).where(eq(cloudConnections.id, connection.id));
    await recordChange(db, {
      action: "cloudaccount.connection_deleted",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::CloudConnection",
      resourceId: connection.id,
      details: { name: connection.name },
    });
  });
}
