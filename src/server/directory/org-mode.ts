/**
 * Single-org and multi-org installations (feature 013, research R1). The mode is an installation setting: the
 * console's `directory.orgs.mode`, else CORE_PLATFORM_ORG_MODE, else single-org. Orgs and their data are the same in
 * both; the mode decides what people see and how the org of a page is chosen.
 *
 * This module has no Better Auth import, so the operator CLI can use it.
 */
import "server-only";

export type OrgMode = "single" | "multi";

export const ORG_MODES: readonly OrgMode[] = ["single", "multi"];
export const ORG_MODE_VARIABLE = "CORE_PLATFORM_ORG_MODE";

export class InstallationModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallationModeError";
  }
}

const isOrgMode = (value: unknown): value is OrgMode => ORG_MODES.includes(value as OrgMode);

/** The installation's mode: the option, else the environment variable, else "single". */
export function resolveOrgMode(
  option: OrgMode | undefined,
  env: Record<string, string | undefined> = process.env,
): OrgMode {
  if (option !== undefined) {
    if (!isOrgMode(option)) throw new InstallationModeError(`directory.orgs.mode must be "single" or "multi".`);
    return option;
  }
  const value = env[ORG_MODE_VARIABLE];
  if (value === undefined || value === "") return "single";
  if (!isOrgMode(value)) {
    throw new InstallationModeError(`${ORG_MODE_VARIABLE} must be "single" or "multi", not "${value}".`);
  }
  return value;
}

/** Whether people may create orgs: only in a multi-org installation that allows it. */
export function orgCreationAllowed(mode: OrgMode, allowCreation: boolean | undefined): boolean {
  return mode === "multi" && allowCreation === true;
}

/** The startup warning for `allowCreation` in a single-org installation, or null. */
export function orgCreationWarning(mode: OrgMode, allowCreation: boolean | undefined): string | null {
  return mode === "single" && allowCreation === true
    ? '[core-platform] directory.orgs.allowCreation is ignored: this is a single-org installation, which has one org. Set directory.orgs.mode to "multi" to let people create orgs.'
    : null;
}
