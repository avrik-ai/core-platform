/**
 * Extension services (contracts/extensions.md › Services): the database, authorization, sign-in requirements,
 * provisioning, memberships, audit records and secrets an extension's routes, hooks and pages need, so it never writes
 * `core_platform` tables itself or reads the auth secret. A console builds them once per extension and passes them to
 * its `connect`; `extensionServices` builds them for one-off commands, such as an extension's migrate command, with no
 * console.
 */
import "server-only";

import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { sessions } from "../../db/schema/auth";
import { orgMembers, users } from "../../db/schema/identity";
import { type AuthAuditActor, recordAuthEvent } from "../auth/audit";
import {
  emailDomain,
  liftRequirement,
  listRequirements,
  requirementFor,
  SignInRequirementError,
  setRequirement,
} from "../auth/requirements";
import type { CorePlatformAuthz } from "../authz/create-authz";
import { createProvisioningApi, type ProvisioningApi, ProvisioningError } from "../directory/provisioning";
import { trustedDatabase } from "../trust/database";
import { registerSealedTables, sealedTableFor } from "../trust/registry";
import { loadVerifiedState, rowsOf } from "../trust/state";
import { keysOf, rowVerifies } from "../trust/verify";
import { ExtensionServiceError, SecretUnreadableError } from "./errors";
import type { Extension, ExtensionActor, ExtensionServices, SignInProvider } from "./types";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const PURPOSE = /^[a-z0-9-]{1,63}$/;
/** Better Auth's base path, where `auth.handler` answers. */
const AUTH_BASE_PATH = "/api/auth/";
const SECRET_VERSION = "v1";
/** Fresh sessions a first sign-in may set the org of: the one that just signed in, created moments before. */
const JOIN_SESSION_WINDOW_MS = 5 * 60_000;

type ServiceContext = {
  db: CorePlatformDatabase;
  authz: CorePlatformAuthz | null;
  /** The console's Better Auth handler; none in one-off commands. */
  authHandler?: (request: Request) => Promise<Response>;
  secret: string;
  extension: Extension;
  /** Every extension's sign-in providers, which decide whether a session meets a requirement. */
  providers: readonly SignInProvider[];
  provisioning?: ProvisioningApi;
};

function isAccess(actor: ExtensionActor): actor is Exclude<ExtensionActor, { system: string }> {
  return "identity" in actor;
}

function auditActor(actor: ExtensionActor): AuthAuditActor {
  if (!isAccess(actor)) return { type: "system", label: actor.system };
  const principal = actor.identity.principal;
  return principal.type === "user"
    ? { type: "user", id: principal.userId, label: principal.email }
    : { type: "service_account", id: principal.serviceAccountId, label: principal.name };
}

function orgOf(extension: Extension, actor: ExtensionActor, orgId: string | undefined): string {
  const current = isAccess(actor) ? actor.identity.orgId : null;
  const org = orgId ?? current;
  if (!org) throw new ExtensionServiceError(extension.id, "a system actor needs an orgId");
  if (current && orgId && orgId !== current) {
    throw new ExtensionServiceError(extension.id, "a person can only change their current org");
  }
  return org;
}

function secretKey(secret: string, extension: Extension, purpose: string): Buffer {
  if (!PURPOSE.test(purpose))
    throw new ExtensionServiceError(extension.id, "a secret purpose must match ^[a-z0-9-]{1,63}$");
  return Buffer.from(hkdfSync("sha256", secret, "core-platform:extension-secrets", `${extension.id}:${purpose}`, 32));
}

/** `auth.handler`: the console's handler, for requests under Better Auth's base path only. */
function authHandler(extension: Extension, handle: (request: Request) => Promise<Response>) {
  return (request: Request) => {
    if (!new URL(request.url).pathname.startsWith(AUTH_BASE_PATH)) {
      throw new ExtensionServiceError(extension.id, "auth.handler answers only requests under /api/auth");
    }
    return handle(request);
  };
}

/** Audit actions that record a membership's end, whoever ended it. */
const MEMBERSHIP_ENDED = ["platform:member:removed", "platform:member:left", "platform:provisioning:member-ended"];

/** Whether the person was a member of the org before and isn't now, by the audit log's record of it ending. */
async function formerMember(db: CorePlatformDatabase, orgId: string, userId: string): Promise<boolean> {
  const [ended] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        eq(auditLog.resourceId, userId),
        or(inArray(auditLog.action, MEMBERSHIP_ENDED), sql`${auditLog.details} @> '{"membership":"ended"}'::jsonb`),
      ),
    )
    .limit(1);
  return ended !== undefined;
}

export function createExtensionServices(context: ServiceContext): ExtensionServices {
  const { db, extension } = context;
  const own = new Set(extension.signIn.providers.map((provider) => provider.id));
  const declared = new Set(Object.keys(extension.authorization.auditActions ?? {}));
  const provisioning = context.provisioning ?? createProvisioningApi(db, extension);
  const ownProvider = (provider: string, refuse: (message: string) => Error) => {
    if (!own.has(provider)) throw refuse(`"${provider}" isn't one of the extension's sign-in providers`);
  };

  return {
    db,
    trust: {
      verifies: (table, row) => rowVerifies(db, table, row),
      async state(key) {
        const state = await loadVerifiedState(db, await keysOf(db), key);
        return {
          locked: state.locked !== null,
          rows: <Row extends Record<string, unknown>>(table: unknown) => {
            const sealed = sealedTableFor(table);
            if (!sealed) throw new ExtensionServiceError(extension.id, "that table isn't sealed");
            return rowsOf<Row>(state, sealed.name);
          },
        };
      },
    },
    authz: context.authz,
    auth: context.authHandler ? { handler: authHandler(extension, context.authHandler) } : null,
    requirements: {
      list: (orgId) => listRequirements(db, orgId),
      async set(actor, input) {
        ownProvider(input.provider, (message) => new SignInRequirementError("invalid", message));
        const orgId = orgOf(extension, actor, input.orgId);
        const principal = isAccess(actor) ? actor.identity.principal : null;
        await setRequirement(db, context.providers, {
          orgId,
          domain: input.domain,
          provider: input.provider,
          actor: auditActor(actor),
          session:
            principal?.type === "user" && isAccess(actor)
              ? { providerId: actor.identity.ssoProviderId ?? null, email: principal.email }
              : null,
        });
      },
      async lift(actor, input) {
        const orgId = orgOf(extension, actor, input.orgId);
        const domain = input.domain.trim().toLowerCase();
        const existing = (await listRequirements(db, orgId)).find((requirement) => requirement.domain === domain);
        if (!existing) return false;
        ownProvider(existing.provider, (message) => new SignInRequirementError("invalid", message));
        return liftRequirement(db, { orgId, domain, actor: auditActor(actor) });
      },
    },
    provisioning,
    memberships: {
      async join(orgId, userId, input) {
        ownProvider(input.provider, (message) => new ExtensionServiceError(extension.id, message));
        const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
        if (!user) throw new ProvisioningError("not-found", "Not found");
        const requirement = await requirementFor(db, user.email);
        if (requirement && requirement.orgId !== orgId) {
          throw new ProvisioningError("invalid", `${emailDomain(user.email)} is a domain another org requires`);
        }
        const now = new Date();
        // Someone an admin removed, who left, or whose directory ended their membership doesn't come back by signing
        // in: the identity provider may still let them in after the org no longer does. Removal deletes the
        // membership, so the audit log is where a former member shows. An invitation or the directory re-adds them.
        const [member] = await db
          .select({ id: orgMembers.id })
          .from(orgMembers)
          .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
        if (!member && (await formerMember(db, orgId, userId))) return { joined: false, former: true };
        const joined = await db
          .insert(orgMembers)
          .values({ orgId, userId, status: "active", lastSsoAt: now, lastUsedAt: now })
          .onConflictDoNothing({ target: [orgMembers.orgId, orgMembers.userId] })
          .returning({ id: orgMembers.id });
        if (joined.length === 0) {
          await db
            .update(orgMembers)
            .set({ lastSsoAt: now })
            .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
          return { joined: false };
        }
        // Someone signing in for the first time had no membership when their session was made, so give it the org.
        await db
          .update(sessions)
          .set({ activeOrgId: orgId })
          .where(
            and(
              eq(sessions.userId, userId),
              isNotNull(sessions.ssoProviderId),
              isNull(sessions.activeOrgId),
              gt(sessions.createdAt, new Date(now.getTime() - JOIN_SESSION_WINDOW_MS)),
            ),
          );
        await recordAuthEvent(db, {
          kind: "admin_change",
          orgId,
          actor: { type: "system", label: input.provider },
          action: "platform:signin:member-joined",
          resourceType: "OrgMember",
          resourceId: userId,
          source: "auth",
          details: { provider: input.provider },
        });
        return { joined: true };
      },
    },
    audit: {
      async record(actor, input) {
        if (!declared.has(input.action)) {
          throw new ExtensionServiceError(extension.id, `the audit action "${input.action}" isn't one it declares`);
        }
        await recordAuthEvent(db, {
          kind: "admin_change",
          orgId: input.orgId,
          actor: auditActor(actor),
          action: input.action,
          resourceType: input.resource.type,
          resourceId: input.resource.id,
          details: input.details ?? {},
          source: extension.id,
        });
      },
    },
    secrets: {
      async encrypt(purpose, plaintext) {
        const key = secretKey(context.secret, extension, purpose);
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
        return `${SECRET_VERSION}.${Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url")}`;
      },
      async decrypt(purpose, ciphertext) {
        const key = secretKey(context.secret, extension, purpose);
        const [version, encoded] = ciphertext.split(".");
        if (version !== SECRET_VERSION || !encoded) throw new SecretUnreadableError();
        const raw = Buffer.from(encoded, "base64url");
        if (raw.length < 12 + 16) throw new SecretUnreadableError();
        try {
          const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
          decipher.setAuthTag(raw.subarray(raw.length - 16));
          return Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString("utf8");
        } catch {
          throw new SecretUnreadableError();
        }
      },
    },
  };
}

/** Builds services for every extension of a console and calls each extension's `connect`. */
export function connectExtensions(
  context: Omit<ServiceContext, "extension" | "providers" | "provisioning"> & {
    extensions: readonly Extension[];
    provisioning?: (extension: Extension) => ProvisioningApi;
  },
): Map<string, ExtensionServices> {
  const { extensions, provisioning, ...shared } = context;
  const providers = extensions.flatMap((extension) => extension.signIn.providers);
  const connected = new Map<string, ExtensionServices>();
  for (const extension of extensions) {
    const services = createExtensionServices({
      ...shared,
      extension,
      providers,
      ...(provisioning ? { provisioning: provisioning(extension) } : {}),
    });
    extension.connect?.(services);
    connected.set(extension.id, services);
  }
  return connected;
}

/**
 * The services each extension gets, for one-off commands with no console, such as an extension's migrate command. It
 * calls each extension's `connect` as a console would. `authz` and `auth` are null, since there are no requests.
 */
export function extensionServices(options: {
  database: CorePlatformDatabase;
  secret: string;
  extensions: readonly Extension[];
}): Map<string, ExtensionServices> {
  if (!options.secret || options.secret.length < 32) {
    throw new Error("extensionServices: `secret` must be the console's auth secret, at least 32 characters.");
  }
  registerSealedTables(options.extensions.flatMap((extension) => extension.sealedTables));
  return connectExtensions({
    db: trustedDatabase(options.database),
    authz: null,
    secret: options.secret,
    extensions: options.extensions,
  });
}
