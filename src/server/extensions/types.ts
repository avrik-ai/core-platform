/**
 * The extension API's shapes (feature 012, specs/012-editions-extension-points/contracts/extensions.md). They are
 * contract under constitution Principle V: they change only additively in minor versions. The extension points are
 * reserved for extensions signed by Avrik (FR-006a), and described for their maintainers in the feature's contracts
 * rather than in the public docs (FR-006b).
 */
import "server-only";

import type { ZodType } from "zod";

import type { Loader } from "../../platform/module/define-module";
import type { AuthHook, AuthParts, OrgEntryInput } from "../auth/internals";
import type { ActionDeclaration } from "../authz/declarations";
import type { DefinedResourceType } from "../authz/schema";
import type { ModuleAdminPageProps, ModulePageProps } from "../console/types";
import type { ProvisioningApi } from "../directory/provisioning";
import type { ExtensionCertificate } from "./certificate";

/** What an action is for, which decides what still works without a license (FR-026, research R10). */
export type ActionUse = "read" | "remove" | "change";

/** An extension's action: always `platform:<noun>:<verb>`, on the platform's Org or App types. */
export type ExtensionActionDeclaration = Omit<ActionDeclaration, "resourceType"> & {
  resourceType: "Org" | "App" | ("Org" | "App")[];
  use: ActionUse;
  /** Built-in roles that include it, such as "security-admin" and "auditor". Org Owner and Org Admin always do. */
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
  /** Without a license: open read-only with the upgrade notice, or show the upgrade screen (FR-026). */
  unlicensed: "read-only" | "upgrade";
  load: Loader<ModuleAdminPageProps & { license: ExtensionLicenseView }>;
};

/** A home tab, like a module dashboard. */
export type ExtensionDashboard = { id: string; label: string; action: string; load: Loader<ModulePageProps> };

/** What an extension page knows about its license. */
export type ExtensionLicenseView = { feature: string | null; licensed: boolean; canChange: boolean };

/** What an extension registers with `provisioning` (research R6); it receives the API when the console is built. */
export type ProvisioningContribution = { connect: (api: ProvisioningApi) => void };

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
  }
>;
