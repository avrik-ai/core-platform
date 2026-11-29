/**
 * defineExtension (feature 012, research R1 and R2, contracts/extensions.md): checks an extension's declaration and
 * its certificate, and returns it ready for createConsole. It throws ExtensionDeclarationError for anything wrong with
 * one extension; clashes between extensions, modules and the platform are found by compose.ts when the console is
 * built.
 */
import "server-only";

import { certificateProblem, checkCertificate } from "./certificate";
import { ExtensionDeclarationError } from "./errors";
import type { Extension, ExtensionDeclaration } from "./types";

export const EXTENSION_ID = /^[a-z][a-z0-9-]{1,30}$/;
const PLATFORM_ACTION = /^platform:[a-z0-9-]+:[a-z0-9-]+$/;
const PROVIDER_ID = /^[a-z0-9-]{1,63}$/;
/**
 * Paths core-platform and Better Auth serve, whose limits a provider's rate limits can't change or switch off: the
 * password and email routes, the provider callbacks, sessions, accounts and backend tokens.
 */
const LIMITED_BY_CORE = [
  "/core-platform",
  "/callback",
  "/oauth2",
  "/get-session",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/sign-out",
  "/update-user",
  "/delete-user",
  "/link-social",
  "/unlink-account",
  "/list-accounts",
  "/account-info",
  "/refresh-token",
  "/get-access-token",
  "/token",
  "/jwks",
  "/sign-in",
  "/sign-up",
  "/change-password",
  "/change-email",
  "/request-password-reset",
  "/send-verification-email",
  "/forget-password",
  "/reset-password",
  "/verify-email",
  "/email-otp",
];
const RATE_LIMIT_PATH = /^\/[A-Za-z0-9_./:-]+(\/\*)?$/;
const PATH = /^[a-z0-9-]{1,63}$/;
const USES = new Set(["read", "remove", "change"]);
/** Better Auth's core models, which live in `core_platform`: extension plugins can't add fields to them. */
const CORE_MODELS = new Set(["user", "session", "account", "verification"]);

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) (seen.has(value) ? repeated : seen).add(value);
  return [...repeated];
}

export function defineExtension(declaration: ExtensionDeclaration): Extension {
  const id = declaration.id;
  const refuse = (problem: string): never => {
    throw new ExtensionDeclarationError(id, problem);
  };
  if (!EXTENSION_ID.test(id)) refuse("the id must match ^[a-z][a-z0-9-]{1,30}$");
  if (id === "platform") refuse('the id "platform" is the platform\'s');

  const check = checkCertificate(declaration.certificate);
  if (!check.ok) refuse(certificateProblem(check.reason));
  const certificate = (check as Extract<typeof check, { ok: true }>).certificate;
  if (certificate.id !== id) refuse(`certificate is for "${certificate.id}"`);

  const authorization = declaration.authorization ?? { actions: {} };
  for (const [action, declared] of Object.entries(authorization.actions)) {
    if (!action.startsWith("platform:") || !PLATFORM_ACTION.test(action)) {
      refuse(`action "${action}" must be named "platform:<noun>:<verb>"`);
    }
    if (!certificate.namespaces.includes("platform")) {
      refuse('the certificate doesn\'t allow the "platform" namespace');
    }
    if (!USES.has(declared.use)) refuse(`action "${action}" needs a use of read, remove or change`);
  }
  for (const action of Object.keys(authorization.auditActions ?? {})) {
    if (!PLATFORM_ACTION.test(action)) refuse(`audit action "${action}" must be named "platform:<noun>:<verb>"`);
    if (!certificate.namespaces.includes("platform")) {
      refuse('the certificate doesn\'t allow the "platform" namespace');
    }
  }

  const providers = declaration.signIn?.providers ?? [];
  for (const provider of providers) {
    if (!PROVIDER_ID.test(provider.id)) refuse(`sign-in provider "${provider.id}" must match ^[a-z0-9-]{1,63}$`);
    for (const [path, rule] of Object.entries(provider.rateLimits ?? {})) {
      if (!RATE_LIMIT_PATH.test(path) || LIMITED_BY_CORE.some((prefix) => path.startsWith(prefix))) {
        refuse(`sign-in provider "${provider.id}" can't set the rate limit of "${path}"`);
      }
      if (
        rule !== false &&
        !(Number.isInteger(rule.window) && rule.window > 0 && Number.isInteger(rule.max) && rule.max > 0)
      ) {
        refuse(`sign-in provider "${provider.id}": the rate limit of "${path}" needs a whole window and max above 0`);
      }
    }
    for (const plugin of provider.plugins ?? []) {
      for (const [model, table] of Object.entries(plugin.schema ?? {})) {
        if (CORE_MODELS.has(model) && Object.keys(table.fields ?? {}).length > 0) {
          refuse(
            `sign-in provider "${provider.id}": plugin "${plugin.id}" adds the field "${Object.keys(table.fields ?? {})[0]}" to the core model "${model}"`,
          );
        }
      }
    }
  }
  for (const repeated of duplicates(providers.map((provider) => provider.id))) {
    refuse(`sign-in provider "${repeated}" is declared twice`);
  }

  // Condition kinds are built into core-platform. An extension built for a version that took them from extensions
  // is refused, so the two are upgraded together rather than running with conditions defined twice.
  if ("ruleKinds" in declaration) {
    refuse(
      "condition kinds are built into core-platform and extensions can't add them; upgrade the extension together with core-platform",
    );
  }

  const admin = declaration.admin ?? [];
  for (const item of admin) {
    if (!PATH.test(item.path)) refuse(`Admin item "${item.label}" needs a path matching ^[a-z0-9-]{1,63}$`);
    if (item.unlicensed !== "read-only" && item.unlicensed !== "upgrade" && typeof item.unlicensed !== "function") {
      refuse(`Admin item "${item.label}" needs unlicensed: "read-only", "upgrade" or a function choosing one`);
    }
  }
  for (const repeated of duplicates(admin.map((item) => `${item.group}/${item.path}`))) {
    refuse(`Admin item ${repeated} is declared twice`);
  }
  const dashboards = declaration.dashboards ?? [];
  // Home-tab dashboards from extensions aren't served yet; refuse them rather than drop them silently.
  if (dashboards.length > 0) refuse("dashboards from extensions aren't supported by this version of core-platform");
  for (const dashboard of dashboards) {
    if (!PATH.test(dashboard.id)) refuse(`dashboard "${dashboard.id}" must match ^[a-z0-9-]{1,63}$`);
  }
  for (const repeated of duplicates(dashboards.map((dashboard) => dashboard.id))) {
    refuse(`dashboard "${repeated}" is declared twice`);
  }
  const routes = declaration.routes ?? [];
  for (const repeated of duplicates(routes.map((route) => `${route.method} ${route.path}`))) {
    refuse(`route ${repeated} is declared twice`);
  }
  for (const model of Object.keys(declaration.authSchema ?? {})) {
    if (CORE_MODELS.has(model)) refuse(`authSchema can't map the core model "${model}"`);
  }
  if (declaration.connect !== undefined && typeof declaration.connect !== "function")
    refuse("connect must be a function");

  return Object.freeze({
    id,
    version: declaration.version,
    certificate,
    feature: certificate.feature,
    authorization,
    signIn: { providers },
    provisioning: declaration.provisioning ?? null,
    admin,
    dashboards,
    routes,
    authSchema: declaration.authSchema ?? {},
    connect: declaration.connect ?? null,
    sealedTables: declaration.sealedTables ?? [],
  });
}
