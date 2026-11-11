/**
 * createCorePlatformDirectory (contracts/server-directory.md, "Setting up"): orgs, users, teams and Apps on top of
 * features 003 and 004. It registers this feature's routes on feature 003's apiHandler, so products mount that handler
 * from the module that creates the directory.
 */
import "server-only";

import { z } from "zod";

import type { CorePlatformAuth } from "../auth/create-auth";
import { internalsOf } from "../auth/internals";
import type { CorePlatformAuthz } from "../authz/create-authz";
import { authzInternalsOf, matchRoute } from "../authz/internals";
import { ACCENT_BACKGROUNDS } from "./accent";
import { type AppModuleInfo, type DirectoryInternals, registerDirectory, registerForAuth } from "./internals";
import { invitationSignUpCheck } from "./invitations";
import { registerRoutes } from "./routes";

export type AppModule = {
  /** A module declared to createCorePlatformAuthz. */
  id: string;
  label: string;
  description: string;
  /** Paid modules: entitled only with an unexpired entitlements row (feature 009 issues them). */
  license?: { required: true };
  /** The module's App settings tab (FR-019). Feature 007's defineModule() takes this object unchanged. */
  settings?: {
    label: string;
    /** Validates apps.module_config[id]. Field labels come from each field's .describe() text. */
    schema: z.ZodObject;
    /** Must pass the schema; checked by createCorePlatformDirectory. */
    defaults: Record<string, unknown>;
    /** "managers" (default): only people who may manage the App see the tab. "readers": read-only for others. */
    visibility?: "managers" | "readers";
  };
  /**
   * How the module uses cloud accounts (feature 006, FR-012). Its actions on `resourceType`, a type the module declares
   * to createCorePlatformAuthz, are the actions that use cloud accounts; `aws.permissions` is what a connected
   * account's role must grant it. Feature 007's defineModule() takes this object unchanged.
   */
  cloud?: AppModuleCloud | undefined;
};

export type AppModuleCloud = {
  /** A resource type the module declares, such as "CloudAccount". Checks name `<module>::<type>` and the account id. */
  resourceType: string;
  aws?:
    | {
        permissions: {
          /** IAM actions, such as "cloudformation:CreateStack". Wildcards allowed. */
          actions: string[];
          /** Resource ARNs; "*" when absent. */
          resources?: string[] | undefined;
          label: string;
          description: string;
        }[];
      }
    | undefined;
};

export type AppModuleSummary = {
  id: string;
  label: string;
  description: string;
  licensed: boolean;
  hasSettings: boolean;
};

export type CorePlatformDirectoryOptions = {
  modules?: AppModule[];
  /** Whether signed-in people may create orgs from the console (FR-022a). Off by default. */
  orgs?: { allowCreation?: boolean };
  /** Where the product mounts InvitationScreen. Defaults to "/invite". */
  paths?: { invitation?: string };
  /**
   * Org and App addresses that would shadow a console's own paths (feature 007, research R4). createConsole sets this;
   * without it, every valid slug is accepted.
   */
  reservedSlugs?: { org?: readonly string[]; app?: readonly string[] };
  /**
   * Lets org admins set an accent color (feature 007, FR-031), checked against these backgrounds. createConsole sets
   * it when the brand allows org customization; without it, an accent color is refused.
   */
  orgCustomization?: { backgrounds?: { light?: string; dark?: string } };
};

export type CorePlatformDirectory = {
  auth: CorePlatformAuth;
  authz: CorePlatformAuthz;
  /** Every module Apps can turn on: each non-platform module the console provides. */
  modules: AppModuleSummary[];
};

/** A mistake in an AppModule declaration, found when the directory is created. */
export class AppModuleDeclarationError extends Error {
  constructor(module: string, problem: string) {
    super(`App module declaration "${module}": ${problem}`);
    this.name = "AppModuleDeclarationError";
  }
}

/** Declares how a module appears in Apps: whether it needs a license, and its settings tab (research R9). */
export function defineAppModule(declaration: AppModule): AppModule {
  return declaration;
}

const IAM_ACTION = /^[a-z0-9-]+:[A-Za-z0-9*]+$/;

function checkCloud(
  id: string,
  cloud: AppModuleCloud,
  module: { resourceTypes: Map<string, { scope: string }> } | undefined,
) {
  const type = module?.resourceTypes.get(cloud.resourceType);
  if (!type) {
    throw new AppModuleDeclarationError(
      id,
      `cloud.resourceType "${cloud.resourceType}" isn't one of its resource types`,
    );
  }
  if (type.scope !== "app") {
    throw new AppModuleDeclarationError(id, `cloud.resourceType "${cloud.resourceType}" must live in Apps`);
  }
  const permissions = cloud.aws?.permissions;
  if (cloud.aws && (!permissions || permissions.length === 0)) {
    throw new AppModuleDeclarationError(id, "cloud.aws.permissions needs at least one permission");
  }
  for (const permission of permissions ?? []) {
    if (!permission.label?.trim()) throw new AppModuleDeclarationError(id, "each cloud permission needs a label");
    if (permission.actions.length === 0) {
      throw new AppModuleDeclarationError(id, `cloud permission "${permission.label}" lists no actions`);
    }
    for (const action of permission.actions) {
      if (!IAM_ACTION.test(action)) {
        throw new AppModuleDeclarationError(id, `cloud permission action "${action}" isn't "service:Action"`);
      }
    }
  }
}

function moduleInfos(authz: CorePlatformAuthz, declarations: AppModule[]): Map<string, AppModuleInfo> {
  const definition = authzInternalsOf(authz).definition;
  const declared = new Map<string, AppModule>();
  for (const declaration of declarations) {
    if (declared.has(declaration.id)) throw new AppModuleDeclarationError(declaration.id, "it's declared twice");
    if (declaration.id === "platform" || !definition.modules.has(declaration.id)) {
      throw new AppModuleDeclarationError(
        declaration.id,
        "no module with this id was passed to createCorePlatformAuthz",
      );
    }
    if (declaration.cloud) checkCloud(declaration.id, declaration.cloud, definition.modules.get(declaration.id));
    if (declaration.settings) {
      const parsed = declaration.settings.schema.safeParse(declaration.settings.defaults);
      if (!parsed.success) {
        throw new AppModuleDeclarationError(
          declaration.id,
          `its settings defaults don't pass its schema: ${z.prettifyError(parsed.error)}`,
        );
      }
    }
    declared.set(declaration.id, declaration);
  }
  const infos = new Map<string, AppModuleInfo>();
  for (const module of definition.modules.values()) {
    if (module.id === "platform") continue;
    const declaration = declared.get(module.id);
    infos.set(module.id, {
      id: module.id,
      label: declaration?.label ?? module.label,
      description: declaration?.description ?? "",
      licensed: declaration?.license?.required === true,
      settings: declaration?.settings
        ? {
            label: declaration.settings.label,
            schema: declaration.settings.schema,
            defaults: declaration.settings.defaults,
            visibility: declaration.settings.visibility ?? "managers",
          }
        : null,
      cloud: declaration?.cloud ?? null,
    });
  }
  return infos;
}

/** The route groups this feature serves under /api/core-platform/v1 (contracts/http.md). */
const GROUPS = ["/org", "/orgs", "/apps", "/me", "/invitations", "/images"];

export function createCorePlatformDirectory(
  authz: CorePlatformAuthz,
  options: CorePlatformDirectoryOptions = {},
): CorePlatformDirectory {
  const authzInternals = authzInternalsOf(authz);
  const auth003 = internalsOf(authz.auth);
  const modules = moduleInfos(authz, options.modules ?? []);
  const internals: DirectoryInternals = {
    auth: authz.auth,
    authz: authzInternals,
    db: auth003.environment.db,
    environment: auth003.environment,
    modules,
    allowOrgCreation: options.orgs?.allowCreation === true,
    invitationPath: options.paths?.invitation ?? "/invite",
    orgCustomization: options.orgCustomization
      ? {
          backgrounds: {
            light: options.orgCustomization.backgrounds?.light ?? ACCENT_BACKGROUNDS.light,
            dark: options.orgCustomization.backgrounds?.dark ?? ACCENT_BACKGROUNDS.dark,
          },
        }
      : null,
    reservedSlugs: {
      org: new Set(options.reservedSlugs?.org ?? []),
      app: new Set(options.reservedSlugs?.app ?? []),
    },
    routes: [],
  };
  const directory: CorePlatformDirectory = {
    auth: authz.auth,
    authz,
    modules: [...modules.values()].map((module) => ({
      id: module.id,
      label: module.label,
      description: module.description,
      licensed: module.licensed,
      hasSettings: module.settings !== null,
    })),
  };
  registerDirectory(directory, internals);
  registerForAuth(authz.auth, internals);
  registerRoutes(internals, directory);
  auth003.parts.signUpChecks.push(invitationSignUpCheck(internals));

  const prefix = new URL("/api/core-platform/v1", auth003.environment.baseURL).pathname;
  const handle = async (request: Request) => {
    const path = new URL(request.url).pathname.slice(prefix.length) || "/";
    const match = matchRoute(internals.routes, request.method, path);
    if (match === "method") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    if (!match) return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
    try {
      const response = await match.route.handle(request, match.params);
      if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
      return response;
    } catch (error) {
      console.error("[core-platform] directory route failed", error);
      return Response.json({ error: "internal" }, { status: 500, headers: { "cache-control": "no-store" } });
    }
  };
  for (const group of GROUPS) {
    auth003.parts.apiRoutes.push({ method: "*", path: group, handle });
    auth003.parts.apiRoutes.push({ method: "*", path: `${group}/*`, handle });
  }
  return directory;
}
