/**
 * The test extension (feature 012, research R14): a generic extension, signed with an in-memory test key, that core's
 * tests use to exercise every extension point. It's never published, and it isn't the enterprise implementation: its
 * condition kinds are small stand-ins with their own names.
 *
 * - **Rule kinds**: `match` (an attribute is one of several values), `label` (a tag is one of several values) and
 *   `owner` (the principal created the resource).
 * - **Licensed actions** under the feature `test-enterprise`: `platform:testext:read`, `-remove` and `-manage` (read,
 *   remove and change), and Admin pages in Security and Organization that open read-only without a license.
 * - **Services**: `connect` keeps the services the console gives it (`testServices`).
 * - **Routes**: PUT /testext/settings, authorized with `platform:testext:manage` like a platform route and audited
 *   with the declared action `platform:testext:settings-changed`; PUT /testext/requirement, which requires `test-sso`
 *   sign-in for a domain through `requirements.set`; and POST /test-provisioning/users, which provisions a member
 *   through the provisioning API with a bearer test token.
 * - **A sign-in provider**, `test-sso`: a Better Auth plugin endpoint, POST /sign-in/test-sso with an email, that signs
 *   the person in as an identity provider would, with no network. Sessions it creates meet `test-sso` requirements.
 */
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

import {
  authorizeRequest,
  cedarString,
  defineExtension,
  type ExtensionServices,
  type ProvisioningApi,
  type RuleKind,
  type SignInProvider,
  SignInRequirementError,
} from "../../src/server/index.ts";
import { testCertificate } from "./certificates.ts";

const value = z.string().trim().min(1).max(200);
const words = (values: string[]) =>
  values.length <= 1 ? (values[0] ?? "") : `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;
const oneOf = (values: string[], subject: string) =>
  values.length === 1
    ? `${subject} == ${cedarString(values[0] as string)}`
    : `[${values.map(cedarString).join(", ")}].contains(${subject})`;

type Match = { kind: "match"; name: string; values: string[] };
export const matchKind: RuleKind<Match> = {
  kind: "match",
  label: "Attribute is",
  fields: [
    { name: "name", label: "Attribute", type: "attribute" },
    { name: "values", label: "Values", type: "values" },
  ],
  schema: z.object({
    kind: z.literal("match"),
    name: z.string().min(1).max(63),
    values: z.array(value).min(1).max(20),
  }),
  problems: (condition, type) => (condition.name in type.attributes ? [] : [`there's no "${condition.name}" to test`]),
  compile: (condition) => `resource has ${condition.name} && ${oneOf(condition.values, `resource.${condition.name}`)}`,
  summary: (condition, labels) =>
    `${labels.attribute(condition.name)} is ${words(condition.values.map((item) => labels.value(condition.name, item)))}`,
  covers: (deny, allow) => deny.name === allow.name && allow.values.every((item) => deny.values.includes(item)),
  witnesses: (condition) => condition.values.map((item) => ({ attributes: { [condition.name]: item } })),
};

type Label = { kind: "label"; key: string; values: string[] };
export const labelKind: RuleKind<Label> = {
  kind: "label",
  label: "Tag is",
  fields: [
    { name: "key", label: "Tag", type: "tagKey" },
    { name: "values", label: "Values", type: "values" },
  ],
  schema: z.object({ kind: z.literal("label"), key: value, values: z.array(value).min(1).max(20) }),
  problems: (_condition, type) => (type.tags ? [] : ["this resource type has no tags"]),
  compile: (condition) =>
    `resource.hasTag(${cedarString(condition.key)}) && ${oneOf(condition.values, `resource.getTag(${cedarString(condition.key)})`)}`,
  summary: (condition) => `tag ${condition.key} is ${words(condition.values)}`,
  covers: (deny, allow) => deny.key === allow.key && allow.values.every((item) => deny.values.includes(item)),
  witnesses: (condition) => condition.values.map((item) => ({ tags: { [condition.key]: item } })),
};

type Owner = { kind: "owner" };
export const ownerKind: RuleKind<Owner> = {
  kind: "owner",
  label: "Created by the person",
  fields: [{ name: "owner", label: "Created by them", type: "none" }],
  schema: z.object({ kind: z.literal("owner") }),
  problems: (_condition, type) => (type.module === "platform" ? ["this resource type has no creator"] : []),
  compile: () => "resource has createdBy && resource.createdBy == principal",
  summary: () => "they created it",
  covers: () => true,
  witnesses: () => [{ createdByPrincipal: true }],
};

export const TEST_PROVIDER = "test-sso";
export const TEST_SIGN_IN_PATH = "/sign-in/test-sso";
/** Better Auth limits this path to 2 requests a minute for the test provider. */
export const TEST_LIMITED_PATH = "/test-sso/limited";
/** The test provider turns Better Auth's limit off for this path. */
export const TEST_UNLIMITED_PATH = "/test-sso/unlimited";

type EndpointContext = {
  body: { email: string; callbackURL?: string };
  context: {
    internalAdapter: {
      findUserByEmail(email: string): Promise<{ user: { id: string } } | null>;
      createUser(user: Record<string, unknown>): Promise<{ id: string }>;
      createSession(userId: string): Promise<Record<string, unknown> | null>;
      findUserById(id: string): Promise<Record<string, unknown> | null>;
    };
  };
  json(value: unknown): unknown;
};

/** A sign-in that trusts the email it's given, standing in for an identity provider's callback. */
const testSsoPlugin = {
  id: "test-sso",
  endpoints: {
    signInTestSso: createAuthEndpoint(
      TEST_SIGN_IN_PATH,
      { method: "POST", body: z.object({ email: z.string().email(), callbackURL: z.string().optional() }) },
      async (raw) => {
        const ctx = raw as unknown as EndpointContext;
        const email = ctx.body.email.trim().toLowerCase();
        const found = await ctx.context.internalAdapter.findUserByEmail(email);
        const userId =
          found?.user.id ??
          (await ctx.context.internalAdapter.createUser({ email, name: email, emailVerified: true })).id;
        const session = await ctx.context.internalAdapter.createSession(userId);
        if (!session) throw new APIError("FORBIDDEN", { code: "REFUSED", message: "Sign-in refused." });
        const user = await ctx.context.internalAdapter.findUserById(userId);
        await setSessionCookie(raw as never, { session, user } as never);
        // Where the sign-in screen goes next, as an identity provider's redirect would say.
        return ctx.json({ url: ctx.body.callbackURL?.startsWith("/") ? ctx.body.callbackURL : "/" });
      },
    ),
    // Two paths for the provider's rate limits: one it limits through Better Auth, one it leaves unlimited.
    testSsoLimited: createAuthEndpoint(TEST_LIMITED_PATH, { method: "GET" }, async (ctx) => ctx.json({ ok: true })),
    testSsoUnlimited: createAuthEndpoint(TEST_UNLIMITED_PATH, { method: "GET" }, async (ctx) => ctx.json({ ok: true })),
  },
};

const signedInThroughTest = (context: unknown) => (context as { path?: string } | null)?.path === TEST_SIGN_IN_PATH;

/** Makes the next sign-in through the test provider fail, as an unreachable identity provider would. */
export const testProviderFaults: { failNext: boolean } = { failNext: false };

export const testProvider: SignInProvider = {
  id: TEST_PROVIDER,
  option: { label: "Sign in with test SSO", asks: "email", path: TEST_SIGN_IN_PATH },
  plugins: [testSsoPlugin as never],
  rateLimits: { [TEST_LIMITED_PATH]: { window: 60, max: 2 }, [TEST_UNLIMITED_PATH]: false },
  sessionCreate: async (_session, context) => {
    if (!signedInThroughTest(context)) return undefined;
    if (testProviderFaults.failNext) {
      testProviderFaults.failNext = false;
      throw new Error("The identity provider failed.");
    }
    return { providerId: TEST_PROVIDER };
  },
  satisfies: async ({ sessionProviderId, requirement }) =>
    requirement.provider === TEST_PROVIDER && sessionProviderId === TEST_PROVIDER,
  providerUrlFor: async () => `/sign-in?sso=${TEST_PROVIDER}`,
};

/** The services the console gave the extension through `connect`. */
export const testServices: { current: ExtensionServices | null } = { current: null };
/** The provisioning API the console gives the extension. */
export const testProvisioning: { api: ProvisioningApi | null } = { api: null };
export const TEST_PROVISIONING_TOKEN = "test-provisioning-token-0123456789";

export const testExtension = defineExtension({
  id: "testext",
  version: "1.0.0",
  certificate: testCertificate({ id: "testext", features: ["test-enterprise"] }),
  ruleKinds: [matchKind as unknown as RuleKind, labelKind as unknown as RuleKind, ownerKind as unknown as RuleKind],
  signIn: { providers: [testProvider] },
  authorization: {
    actions: {
      "platform:testext:read": {
        label: "View test settings",
        description: "See the test extension's settings.",
        resourceType: "Org",
        level: "read",
        use: "read",
        roles: ["security-admin", "auditor"],
      },
      "platform:testext:remove": {
        label: "Remove test settings",
        description: "Remove the test extension's settings.",
        resourceType: "Org",
        level: "admin",
        use: "remove",
        roles: ["security-admin"],
      },
      "platform:testext:manage": {
        label: "Change test settings",
        description: "Change the test extension's settings.",
        resourceType: "Org",
        level: "admin",
        use: "change",
        roles: ["security-admin"],
      },
    },
    auditActions: {
      "platform:testext:member-provisioned": "Member provisioned by the test extension",
      "platform:testext:settings-changed": "Test settings changed",
    },
  },
  connect: (services) => {
    testServices.current = services;
  },
  provisioning: {
    connect: (api) => {
      testProvisioning.api = api;
    },
  },
  routes: [
    {
      method: "PUT",
      path: "/testext/settings",
      handle: async (request) => {
        const services = testServices.current;
        if (!services?.authz) return new Response(null, { status: 503 });
        const result = await authorizeRequest(services.authz, request, "platform:testext:manage", {
          type: "platform::Org",
        });
        if (result instanceof Response) return result;
        await services.audit.record(result.access, {
          action: "platform:testext:settings-changed",
          orgId: String(result.access.identity.orgId),
          resource: { type: "TestSettings", id: "settings" },
        });
        return Response.json({ changed: true });
      },
    },
    {
      method: "PUT",
      path: "/testext/requirement",
      handle: async (request) => {
        const services = testServices.current;
        if (!services?.authz) return new Response(null, { status: 503 });
        const result = await authorizeRequest(services.authz, request, "platform:testext:manage", {
          type: "platform::Org",
        });
        if (result instanceof Response) return result;
        const { domain } = (await request.json()) as { domain: string };
        try {
          await services.requirements.set(result.access, { domain, provider: TEST_PROVIDER });
        } catch (error) {
          if (error instanceof SignInRequirementError) return Response.json({ error: error.code }, { status: 409 });
          throw error;
        }
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "POST",
      path: "/test-provisioning/users",
      handle: async (request) => {
        if (request.headers.get("authorization") !== `Bearer ${TEST_PROVISIONING_TOKEN}`) {
          return Response.json({ error: "unauthenticated" }, { status: 401 });
        }
        const body = (await request.json()) as { orgId: string; userId: string };
        await testProvisioning.api?.addMember(body.orgId, body.userId, "testext:route", {
          action: "platform:testext:member-provisioned",
        });
        return Response.json({ provisioned: true }, { status: 201 });
      },
    },
  ],
  admin: [
    {
      group: "security",
      path: "test-settings",
      label: "Test settings",
      action: "platform:testext:read",
      unlicensed: "read-only",
      load: () => import("./test-admin-page.tsx"),
    },
    {
      group: "organization",
      path: "test-domains",
      label: "Test domains",
      action: "platform:testext:read",
      unlicensed: "upgrade",
      load: () => import("./test-admin-page.tsx"),
    },
  ],
});

/**
 * Only the test condition kinds, with no actions, feature, pages or provider: for tests that need conditions without
 * the rest of the test extension changing the definition, the registry or the authorization matrix.
 */
export const testKindsExtension = defineExtension({
  id: "testkinds",
  version: "1.0.0",
  certificate: testCertificate({ id: "testkinds" }),
  ruleKinds: [matchKind as unknown as RuleKind, labelKind as unknown as RuleKind, ownerKind as unknown as RuleKind],
});
