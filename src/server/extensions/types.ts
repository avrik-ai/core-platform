/**
 * The extension API's shapes (feature 012, specs/012-editions-extension-points/contracts/extensions.md). They are
 * contract under constitution Principle V: they change only additively in minor versions. The extension points are
 * reserved for extensions signed by Avrik (FR-006a), and described for their maintainers in the feature's contracts
 * rather than in the public docs (FR-006b).
 */
import "server-only";

import type { ZodType } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { Loader } from "../../platform/module/define-module";
import type { AuthHook, AuthParts, OrgEntryInput } from "../auth/internals";
import type { Access } from "../authz/access";
import type { CorePlatformAuthz } from "../authz/create-authz";
import type { ActionDeclaration } from "../authz/declarations";
import type { DefinedResourceType } from "../authz/schema";
import type { ModuleAdminPageProps, ModulePageProps } from "../console/types";
import type { ProvisioningApi } from "../directory/provisioning";
import type { SealedTableDefinition } from "../trust/registry";
import type { ExtensionCertificate } from "./certificate";

/** What an action is for, which decides what still works without a license (FR-026, research R10). */
export type ActionUse = "read" | "remove" | "change";

/** An extension's action: always `platform:<noun>:<verb>`, on the platform's Org or App types. */
export type ExtensionActionDeclaration = Omit<ActionDeclaration, "resourceType"> & {
  resourceType: "Org" | "App" | ("Org" | "App")[];
  use: ActionUse;
  /**
   * Built-in roles that include it, such as "security-admin" and "auditor". Org Owner and Org Admin always do. An
   * org-level change (a `change` or `remove` action on settings that apply to the whole org) names no other role, so
   * only Org Admin and Org Owner make it (feature 013, FR-019); `read` actions may name any.
   */
  roles?: string[];
};

export type ExtensionAuthorization = {
  actions: Record<string, ExtensionActionDeclaration>;
  /** Labels for audit actions the extension records, such as "platform:sso:provider-added". */
  auditActions?: Record<string, string>;
};

/** A domain that must sign in through a provider (research R5). */
export type SignInRequirement = { orgId: string; domain: string; provider: string; setBy: string | null; setAt: Date };

/** A sign-in option on the sign-in screen, as data: the screen asks for the email and posts it to `path`. */
export type SignInOption = { label: string; asks: "email"; path: string };

/** A way to sign in (research R4). Hooks can only refuse; core's own sign-in requirement check always runs first. */
export type SignInProvider = {
  /** `^[a-z0-9-]{1,63}$`, unique across extensions. The enterprise SSO provider is "sso" (FR-025). */
  id: string;
  option?: SignInOption;
  /** Better Auth plugins. A plugin that adds fields to user, session, account or verification is refused. */
  plugins?: { id: string; schema?: Record<string, { fields?: Record<string, unknown> }> }[];
  disabledPaths?: string[];
  /** Request hooks, after core's. Throw to refuse; they can't change the request. */
  before?: AuthHook[];
  /** Before a session is created, after core's requirement check. Return the provider that signed it in, or false. */
  sessionCreate?: (
    session: Record<string, unknown>,
    context: unknown,
  ) => Promise<{ providerId?: string } | false | undefined>;
  /** Before an account is created. Return false to refuse. */
  userCreate?: (user: Record<string, unknown>, context: unknown) => Promise<false | undefined>;
  /** After core's own checks when someone enters an org. */
  orgEntryCheck?: (input: OrgEntryInput) => Promise<"ok" | "sso-required">;
  /** Whether a session signed in through `sessionProviderId` meets a requirement naming this provider. */
  satisfies: (input: { sessionProviderId: string | null; requirement: SignInRequirement }) => Promise<boolean>;
  /** Where an org's sign-in through this provider starts, for SSO_REQUIRED responses. */
  providerUrlFor?: (orgId: string) => Promise<string | null>;
  /** Callback addresses and the provider's own routes. */
  apiRoutes?: AuthParts["apiRoutes"];
  /**
   * Better Auth's rate limits for the provider's own paths under /api/auth, such as `/acme/v2/*`, as Better Auth's
   * `customRules`: a limit per client address and path, or `false` where the provider limits requests itself. Paths
   * core-platform limits (sign-in, sign-up, password and email changes, resets and verification) are refused.
   */
  rateLimits?: Record<string, { window: number; max: number } | false>;
};

/** A field the permission builder shows for a condition, as data (research R7). */
export type RuleKindField = {
  name: string;
  label: string;
  /** "attribute": one of the type's declared attributes; "tagKey": a tag key; "values": a list; "none": no input. */
  type: "attribute" | "tagKey" | "values" | "none";
};

/** A resource value that satisfies a condition: for escalation checks and effective permissions. */
export type ResourceWitness = {
  attributes?: Record<string, string>;
  tags?: Record<string, string>;
  /** The principal created it. */
  createdByPrincipal?: boolean;
};

export type RuleCondition = { kind: string; [field: string]: unknown };

/** A kind of condition on permission rules (FR-019, research R7). */
export type RuleKind<C extends RuleCondition = RuleCondition> = {
  /** `^[a-z][a-z0-9-]{0,62}$`, unique across extensions. */
  kind: string;
  label: string;
  fields: RuleKindField[];
  schema: ZodType<C>;
  /** Problems with a condition on a resource type, such as an undeclared attribute. */
  problems: (condition: C, type: DefinedResourceType) => string[];
  /** A Cedar boolean expression. Core joins it into the rule's `when { … }` with `&&`. */
  compile: (condition: C, context: { type: DefinedResourceType }) => string;
  /** Plain words, such as "where Environment is Production". */
  summary: (
    condition: C,
    labels: {
      type: DefinedResourceType;
      /** An attribute's label, such as "Environment". */
      attribute: (name: string) => string;
      /** A declared value's label, such as "Production", or the value itself. */
      value: (attribute: string, value: string) => string;
    },
  ) => string;
  /** Whether a Deny with `deny` applies wherever an Allow with `allow` does. */
  covers: (deny: C, allow: C) => boolean;
  /** Resource values that satisfy the condition. */
  witnesses: (condition: C) => ResourceWitness[];
};

/** An Admin page in one of the platform's groups (research R8). */
export type ExtensionAdminItem = {
  group: "general" | "organization" | "security";
  /** `^[a-z0-9-]{1,63}$`, served at `/{org}/admin/{group}/{path}`. */
  path: string;
  label: string;
  action: string;
  /**
   * Without a license: open read-only with the upgrade notice, or show the upgrade screen (FR-026). A function chooses
   * per org, such as the upgrade screen while nothing is set up and the read-only view once settings exist. It's called
   * only when the feature isn't licensed; when it throws, the page opens read-only.
   */
  unlicensed: ExtensionUnlicensed;
  load: Loader<ModuleAdminPageProps & { license: ExtensionLicenseView }>;
};

export type ExtensionUnlicensed =
  | "read-only"
  | "upgrade"
  | ((context: { orgId: string }) => Promise<"read-only" | "upgrade">);

/** A home tab, like a module dashboard. */
export type ExtensionDashboard = { id: string; label: string; action: string; load: Loader<ModulePageProps> };

/** What an extension page knows about its license. */
export type ExtensionLicenseView = { feature: string | null; licensed: boolean; canChange: boolean };

/** What an extension registers with `provisioning` (research R6); it receives the API when the console is built. */
export type ProvisioningContribution = { connect: (api: ProvisioningApi) => void };

/** Who an extension acts as: the person or key behind a request, or the extension itself, named by a label. */
export type ExtensionActor = Access | { system: string };

/**
 * What an extension's code uses to read and change core-platform data, given to `connect` once when the console (or
 * `extensionServices`) is built. Each service is bound to the extension: it records audit actions only from the
 * extension's own declarations, names only its own sign-in providers, and keeps its secrets apart from other
 * extensions'.
 */
export type ExtensionServices = {
  /**
   * Checks a full row of a sealed table, the extension's own or the platform's, before the extension relies on it
   * (docs/security.md). A row that doesn't verify raises a tamper alert. The extension never sees key material.
   */
  trust: { verifies(table: unknown, row: Record<string, unknown> | null | undefined): Promise<boolean> };
  /** The console's database. Extensions write only their own schema; core-platform's data changes through these services. */
  db: CorePlatformDatabase;
  /** For `authorizeRequest` in routes. Null in one-off commands, which have no console. */
  authz: CorePlatformAuthz | null;
  /**
   * The console's Better Auth handler, for an extension route that serves a plugin's endpoints at another address, such
   * as SCIM under /api/core-platform/v1. It answers requests under /api/auth only, as if they had been sent there:
   * hooks and rate limits apply. Null in one-off commands.
   */
  auth: { handler(request: Request): Promise<Response> } | null;
  requirements: {
    /** The org's sign-in requirements, by domain. */
    list(orgId: string): Promise<SignInRequirement[]>;
    /**
     * Requires sign-in through one of the extension's providers for a domain of the actor's current org (or `orgId`,
     * for a system actor), audited. Throws SignInRequirementError: `invalid` for a provider that isn't the
     * extension's or a domain another org requires, `lockout` when the person's own session wouldn't meet it.
     */
    set(actor: ExtensionActor, input: { domain: string; provider: string; orgId?: string }): Promise<void>;
    /** Lifts it, audited. False when the org had no requirement for the domain. */
    lift(actor: ExtensionActor, input: { domain: string; orgId?: string }): Promise<boolean>;
  };
  /** The same API `provisioning.connect` receives. */
  provisioning: ProvisioningApi;
  memberships: {
    /**
     * A first sign-in through one of the extension's providers: an active membership with no roles that the console
     * can still remove (not managed), audited as `platform:signin:member-joined`. Refused for an email in a domain
     * another org requires. For an existing member, it only records the sign-in.
     */
    join(orgId: string, userId: string, input: { provider: string }): Promise<{ joined: boolean }>;
  };
  audit: {
    /** Records one of the extension's declared audit actions as an `admin_change`. Refuses any other action. */
    record(
      actor: ExtensionActor,
      input: {
        action: string;
        orgId: string;
        resource: { type: string; id: string };
        details?: Record<string, unknown>;
      },
    ): Promise<void>;
  };
  secrets: {
    /**
     * AES-256-GCM with a key derived by HKDF-SHA256 from the console's auth secret, the extension's id and `purpose`
     * (`^[a-z0-9-]{1,63}$`). The auth secret itself never leaves core-platform.
     */
    encrypt(purpose: string, plaintext: string): Promise<string>;
    /** Throws SecretUnreadableError for text from another purpose, extension or auth secret, or that was changed. */
    decrypt(purpose: string, ciphertext: string): Promise<string>;
  };
};

export type ExtensionDeclaration = {
  /** `^[a-z][a-z0-9-]{1,30}$`; must equal the certificate's id. */
  id: string;
  version: string;
  /** The signed text that admits the extension (research R2). */
  certificate: string;
  authorization?: ExtensionAuthorization;
  signIn?: { providers: SignInProvider[] };
  provisioning?: ProvisioningContribution;
  ruleKinds?: RuleKind[];
  admin?: ExtensionAdminItem[];
  dashboards?: ExtensionDashboard[];
  /** Routes under /api/core-platform/v1, described like platform routes. */
  routes?: AuthParts["apiRoutes"];
  /** Better Auth models mapped to the extension's own tables, outside `core_platform`. */
  authSchema?: Record<string, unknown>;
  /** Called once, when the console (or `extensionServices`) is built, before any request. */
  connect?: (services: ExtensionServices) => void;
  /**
   * The extension's own tables whose rows grant, shape or restrict access, sealed like the platform's
   * (docs/security.md). Each needs a `seal` text column and the triggers `trustTriggersSql` writes, in the extension's
   * own migrations.
   */
  sealedTables?: SealedTableDefinition[];
};

/** A checked extension, as `defineExtension` returns it. */
export type Extension = Readonly<
  Required<Pick<ExtensionDeclaration, "id" | "version">> & {
    certificate: ExtensionCertificate;
    /** The licensed feature from the certificate, or null. */
    feature: string | null;
    authorization: ExtensionAuthorization;
    signIn: { providers: SignInProvider[] };
    provisioning: ProvisioningContribution | null;
    ruleKinds: RuleKind[];
    admin: ExtensionAdminItem[];
    dashboards: ExtensionDashboard[];
    routes: AuthParts["apiRoutes"];
    authSchema: Record<string, unknown>;
    connect: ((services: ExtensionServices) => void) | null;
    sealedTables: SealedTableDefinition[];
  }
>;
