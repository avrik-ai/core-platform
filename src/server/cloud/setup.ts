/**
 * Connection setup (US5; FR-022, FR-023): the org's default region for new connections, and which modules' permissions
 * new templates include, with the template and its grants in plain language. Managers only.
 */
import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { orgs } from "../../db/schema/identity";
import type { Access } from "../authz/access";
import { actorOfIdentity, parse, recordChange } from "../directory/common";
import {
  entitledCloudModules,
  invalid,
  liveOrg,
  notFound,
  regionInput,
  requireManage,
  stale,
  templateModulesOf,
} from "./common";
import { type CloudInternals, cloudOfAccess } from "./internals";
import type { TemplateGrant } from "./providers/aws-template";
import { createHash } from "node:crypto";

export type CloudSetup = {
  providers: { id: "aws"; simulated: boolean; oneClick: boolean }[];
  defaultRegion: string | null;
  /** The stored choice, or the modules the org is entitled to. */
  templateModules: string[];
  modules: {
    id: string;
    label: string;
    entitled: boolean;
    permissions: { label: string; description: string; actions: string[] }[];
  }[];
  /** Null when no provider is configured. */
  template: { body: string; fileName: string; sha256: string } | null;
  grants: TemplateGrant[];
  base: string;
};

const baseOf = (region: string | null, modules: string[] | null) =>
  createHash("sha256")
    .update(JSON.stringify([region, modules]))
    .digest("hex")
    .slice(0, 32);

async function setupOf(internals: CloudInternals, org: typeof orgs.$inferSelect): Promise<CloudSetup> {
  const entitled = new Set((await entitledCloudModules(internals, org.id)).map((module) => module.id));
  const chosen = org.cloudTemplateModules ?? [...entitled];
  const modules = [...internals.modules.values()].sort((a, b) => a.label.localeCompare(b.label));
  const template = internals.provider?.template(
    templateModulesOf(modules.filter((module) => chosen.includes(module.id))),
  );
  return {
    providers: internals.provider
      ? [{ id: "aws", simulated: internals.provider.simulated, oneClick: internals.provider.oneClick }]
      : [],
    defaultRegion: org.cloudDefaultRegion,
    templateModules: [...chosen].sort(),
    modules: modules.map((module) => ({
      id: module.id,
      label: module.label,
      entitled: entitled.has(module.id),
      permissions: module.permissions.map((permission) => ({
        label: permission.label,
        description: permission.description,
        actions: [...permission.actions],
      })),
    })),
    template: template ? { body: template.body, fileName: template.fileName, sha256: template.sha256 } : null,
    grants: template?.grants ?? [],
    base: baseOf(org.cloudDefaultRegion, org.cloudTemplateModules),
  };
}

export async function getCloudSetup(access: Access): Promise<CloudSetup> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  const org = await liveOrg(internals.db, orgId);
  if (!org) throw notFound();
  return setupOf(internals, org);
}

const updateInput = z.object({
  base: z.string(),
  defaultRegion: regionInput.nullable().optional(),
  /** null resets to "the modules the org is entitled to". */
  templateModules: z.array(z.string().max(64)).max(100).nullable().optional(),
});

export async function updateCloudSetup(access: Access, input: z.input<typeof updateInput>): Promise<CloudSetup> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  const data = parse(updateInput, input);
  for (const id of data.templateModules ?? []) {
    if (!internals.modules.has(id)) throw invalid(`There's no module called ${id} that uses cloud accounts.`);
  }
  const updated = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const [org] = await db
      .select()
      .from(orgs)
      .where(and(eq(orgs.id, orgId), isNull(orgs.removedAt)))
      .for("update");
    if (!org) throw notFound();
    if (baseOf(org.cloudDefaultRegion, org.cloudTemplateModules) !== data.base) throw stale();
    const changes = {
      ...(data.defaultRegion !== undefined ? { cloudDefaultRegion: data.defaultRegion } : {}),
      ...(data.templateModules !== undefined
        ? { cloudTemplateModules: data.templateModules === null ? null : [...new Set(data.templateModules)].sort() }
        : {}),
    };
    const [row] = await db.update(orgs).set(changes).where(eq(orgs.id, orgId)).returning();
    if (!row) throw stale();
    await recordChange(db, {
      action: "cloudaccount.setup_updated",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::Org",
      resourceId: orgId,
      details: {
        before: { defaultRegion: org.cloudDefaultRegion, templateModules: org.cloudTemplateModules },
        after: { defaultRegion: row.cloudDefaultRegion, templateModules: row.cloudTemplateModules },
      },
    });
    return row;
  });
  return setupOf(internals, updated);
}
