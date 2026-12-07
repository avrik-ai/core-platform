/**
 * What single sign-on and SCIM share while the process runs: the services core-platform gives the extension through
 * `connect`, for its routes, hooks and pages, and the options `identityProviders()` was called with. A process has one
 * console, which connects once when it's built; a command connects through command-services.ts.
 */
import "server-only";

import type { ExtensionServices } from "../extensions/types";

type Settings = {
  /** Which features are on. */
  sso: boolean;
  scim: boolean;
  /** Origins discovery, the connection test and sign-in may reach over plain http or at private addresses. */
  trustedOrigins: string[];
  /** DNS lookups for domain verification; tests pass a fake. */
  resolveTxt?: ((name: string) => Promise<string[][]>) | undefined;
  /** Better Auth's address for the console, such as https://console.example.com/api/auth, set when its auth starts. */
  authBaseURL?: string;
};

export const settings: Settings = { sso: false, scim: false, trustedOrigins: [] };

let connected: ExtensionServices | null = null;

export function connectServices(services: ExtensionServices): void {
  connected = services;
}

/** The services, once connected. Code that runs before a console or command connects is a bug, so it throws. */
export function services(): ExtensionServices {
  if (!connected) throw new Error("core-platform: identityProviders() isn't connected to a console yet.");
  return connected;
}

/** The services' authorization, which only a console has. */
export function authz(): NonNullable<ExtensionServices["authz"]> {
  const value = services().authz;
  if (!value) throw new Error("core-platform: authorization needs a console; one-off commands have none.");
  return value;
}

/** Learns the console's auth address when Better Auth starts, for callback and SCIM addresses. */
export function learnAuthAddress(context: { baseURL: string }): void {
  if (context.baseURL) settings.authBaseURL = context.baseURL.replace(/\/$/, "");
}

/** Better Auth's address for this console, once its auth has started. */
export function authBaseURL(): string {
  if (!settings.authBaseURL) throw new Error("core-platform: the console's auth hasn't started yet.");
  return settings.authBaseURL;
}

/**
 * The rows of a sealed table (domains, connections, SCIM tokens) that the platform wrote. Pass whole rows, as selected:
 * a seal covers every column. One that doesn't verify raises a tamper alert and is left out, so a row put in with SQL
 * grants nothing.
 */
export async function verifiedRows<Row extends Record<string, unknown>>(table: unknown, rows: Row[]): Promise<Row[]> {
  const kept: Row[] = [];
  for (const row of rows) if (await services().trust.verifies(table, row)) kept.push(row);
  return kept;
}
