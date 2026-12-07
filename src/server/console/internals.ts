/** What a console holds, kept off the public object (feature 007). */
import "server-only";

import type { Loader, Module } from "../../platform/module/define-module";
import type { Brand } from "../../ui/brand/define-brand";
import type { CorePlatformAuth } from "../auth/create-auth";
import type { CorePlatformAuthz } from "../authz/create-authz";
import type { ModuleAuthorization } from "../authz/declarations";
import type { CorePlatformDirectory } from "../directory/create-directory";
import type { OrgMode } from "../directory/org-mode";
import type { Extension } from "../extensions/types";
import type { TrustOptions, TrustRuntime } from "../trust/runtime";
import type { ContentSecurityPolicySources } from "./proxy";
import type { RouteTable } from "./routes";
import type { LandingPageProps } from "./types";

export type ConsoleInternals = {
  brand: Brand;
  landing: Loader<LandingPageProps>;
  modules: readonly Module[];
  extensions: readonly Extension[];
  table: RouteTable;
  auth: CorePlatformAuth;
  authz: CorePlatformAuthz;
  directory: CorePlatformDirectory;
  /** The authorization declarations given to createCorePlatformAuthz, with each paid module's license. */
  authorization: ModuleAuthorization[];
  reservedSlugs: { org: string[]; app: string[] };
  /** Feature 013: single-org or multi-org, from the directory. */
  orgMode: OrgMode;
  /** Each module's nav accent after the contrast check (research R13), or undefined for the console's own. */
  accents: Record<string, string | undefined>;
  baseURL: string;
  /** What a product adds to the pages' Content-Security-Policy, or false when it sets its own. */
  contentSecurityPolicy: ContentSecurityPolicySources | false;
  /** The console's key provider and keyring (src/server/trust). */
  trust: TrustRuntime;
  trustOptions: TrustOptions;
};

const registry = new WeakMap<object, ConsoleInternals>();

export function registerConsole(console: object, internals: ConsoleInternals) {
  registry.set(console, internals);
}

export function consoleInternalsOf(console: object): ConsoleInternals {
  const internals = registry.get(console);
  if (!internals) throw new Error("Pass the object that createConsole returned.");
  return internals;
}
