/**
 * What an installation still has for a sign-in provider or a directory the console no longer offers, such as after
 * turning single sign-on or SCIM off (docs/identity-providers.md). Neither is dropped silently: a sign-in requirement
 * goes on refusing every other way in, and people a directory managed stay locked to it. So the console says so when it
 * starts, with the command that ends each.
 */
import "server-only";

import { and, eq, isNotNull, isNull, notInArray, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { orgMembers, orgs } from "../../db/schema/identity";
import { signInRequirements } from "../../db/schema/sign-in-requirements";
import { teams } from "../../db/schema/teams";
import { EXTENSION_ID, SCIM_PROVIDER } from "../identity/declaration";
import type { Extension } from "./types";

/** Orgs named in one warning, and requirements warned about one by one; the rest are counted. */
const NAMED = 5;

function named(slugs: string[]): string {
  const shown = slugs.slice(0, NAMED).join(", ");
  return slugs.length > NAMED ? `${shown} and ${slugs.length - NAMED} more` : shown;
}

/** The warnings to log at start-up, one line each. */
export async function unservedWarnings(db: CorePlatformDatabase, extensions: readonly Extension[]): Promise<string[]> {
  const warnings: string[] = [];
  const providers = extensions.flatMap((extension) => extension.signIn.providers.map((provider) => provider.id));

  const requirements = await db
    .select({ slug: orgs.slug, domain: signInRequirements.domain, provider: signInRequirements.provider })
    .from(signInRequirements)
    .innerJoin(orgs, eq(orgs.id, signInRequirements.orgId))
    .where(
      and(
        isNull(orgs.removedAt),
        ...(providers.length > 0 ? [notInArray(signInRequirements.provider, providers)] : []),
      ),
    )
    .orderBy(orgs.slug, signInRequirements.domain);
  for (const { slug, domain, provider } of requirements.slice(0, NAMED)) {
    warnings.push(
      `the org "${slug}" requires ${provider} sign-in for ${domain}, but this console doesn't offer it, so nobody can enter the org. Turn it on again, or run \`core-platform signin requirements remove --org ${slug} --domain ${domain} --yes\`.`,
    );
  }

  if (requirements.length > NAMED) {
    warnings.push(
      `${requirements.length - NAMED} more sign-in requirements name a provider this console doesn't offer.`,
    );
  }

  // An extension's people and teams are managed as "<extension>:<connection>". SCIM can be off while its extension is in.
  const managing = extensions
    .map((extension) => extension.id)
    .filter((id) => id !== EXTENSION_ID || providers.includes(SCIM_PROVIDER));
  const orphaned = new Map<string, Set<string>>();
  for (const table of [orgMembers, teams] as const) {
    const manager = sql<string>`split_part(${table.managedBy}, ':', 1)`;
    const rows = await db
      .selectDistinct({ slug: orgs.slug, manager })
      .from(table)
      .innerJoin(orgs, eq(orgs.id, table.orgId))
      .where(
        and(
          isNotNull(table.managedBy),
          isNull(orgs.removedAt),
          ...(table === teams ? [isNull(teams.removedAt)] : []),
          ...(managing.length > 0 ? [notInArray(manager, managing)] : []),
        ),
      );
    for (const row of rows) orphaned.set(row.manager, (orphaned.get(row.manager) ?? new Set()).add(row.slug));
  }
  for (const [manager, slugs] of orphaned) {
    const what = manager === EXTENSION_ID ? "SCIM" : `the extension "${manager}"`;
    const fix =
      manager === EXTENSION_ID
        ? " Turn SCIM on again, or run `core-platform scim release --org <slug> --yes` for each."
        : " Include the extension again.";
    warnings.push(
      `${what} manages people or teams in ${named([...slugs].sort())}, but this console doesn't offer it, so admins can't change them and nothing updates them.${fix}`,
    );
  }
  return warnings;
}
