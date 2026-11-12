/**
 * Modules in Apps (US5; research R9): which modules the console provides, whether the org is entitled to each,
 * whether each App has it on, and each module's settings, validated by the module's own schema and stored only under
 * apps.module_config[moduleId] (constitution Principle IV).
 */
import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apps } from "../../db/schema/apps";
import { CorePlatformAdminError } from "../auth/admin";
import type { Access } from "../authz/access";
import { actorFor, requireAllowed } from "../authz/admin";
import type { ResourceRef } from "../authz/declarations";
import { moduleStage, orgLicensing } from "../license/org-licensing";
import { refuseOverAppLimit } from "../license/seats";
import {
  actorOfIdentity,
  directoryOfAccess,
  invalidFields,
  invalidMessage,
  notFound,
  orgOfAccess,
  parse,
  recordChange,
  stale,
} from "./common";
import type { AppModuleInfo, DirectoryInternals } from "./internals";
import { createHash } from "node:crypto";

/**
 * The module ids the org is entitled to: free modules always, and paid ones whose license isn't locked (FR-018;
 * feature 009, research R13). Derived from the org's key, the installation key and its grants, as the authorization
 * snapshot is, so the two can't disagree.
 */
export async function entitledModules(
  db: CorePlatformDatabase,
  internals: DirectoryInternals,
  orgId: string,
  now: Date = new Date(),
) {
  const licensing = await orgLicensing(db, orgId, { now });
  const licensed = (id: string) => {
    const stage = licensing.modules.get(id)?.stage;
    return stage !== undefined && stage !== "locked" && stage !== "not-licensed";
  };
  return new Set(
    [...internals.modules.values()].filter((module) => !module.licensed || licensed(module.id)).map((m) => m.id),
  );
}

/** Refuses changes to a paid module that's read-only until its license is renewed (feature 009, FR-016). */
export async function refuseReadOnly(db: CorePlatformDatabase, module: AppModuleInfo, orgId: string) {
  if (!module.licensed) return;
  const stage = await moduleStage(db, orgId, module.id);
  // Locked is stricter than read-only: neither may change the module (FR-016, FR-017).
  if (stage === "read-only" || stage === "locked") {
    throw new CorePlatformAdminError(
      "module-read-only",
      `${module.label} ${stage === "locked" ? "is locked" : "is read-only"} until the license is renewed, so it can't be changed.`,
    );
  }
}

/** A new module's starting settings. */
export const defaultsFor = (module: AppModuleInfo): Record<string, unknown> =>
  module.settings ? structuredClone(module.settings.defaults) : {};

/** A fingerprint of one module's stored settings, so saving another module's settings doesn't make these stale. */
export const settingsBase = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null))
    .digest("hex")
    .slice(0, 32);

export type AppModuleState = {
  moduleId: string;
  label: string;
  description: string;
  entitled: boolean;
  enabled: boolean;
  /** False for a module the console no longer provides that the App still has on. */
  available: boolean;
  hasSettings: boolean;
};

/** The App, if it's the org's and not removed. With `lock`, its row is locked until the transaction ends. */
async function appRow(db: CorePlatformDatabase, orgId: string, id: string, options: { lock?: boolean } = {}) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const query = db
    .select()
    .from(apps)
    .where(and(eq(apps.id, id), eq(apps.orgId, orgId), isNull(apps.removedAt)));
  const [row] = options.lock ? await query.for("update") : await query;
  return row;
}

const appRef = (id: string): ResourceRef => ({ type: "platform::App", id });

/** The modules a new App can start with, for the create dialog (FR-010): needs platform:app:create. */
export async function listOrgModules(access: Access) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:create");
  const entitled = await entitledModules(internals.db, internals, orgId);
  return [...internals.modules.values()].map((module) => ({
    moduleId: module.id,
    label: module.label,
    description: module.description,
    entitled: entitled.has(module.id),
  }));
}

export async function listAppModules(access: Access, input: { id: string }): Promise<AppModuleState[]> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:read", appRef(input.id));
  const app = await appRow(internals.db, orgId, input.id);
  if (!app) throw notFound();
  const entitled = await entitledModules(internals.db, internals, orgId);
  const enabled = new Set(app.enabledModules);
  const states: AppModuleState[] = [...internals.modules.values()].map((module) => ({
    moduleId: module.id,
    label: module.label,
    description: module.description,
    entitled: entitled.has(module.id),
    enabled: enabled.has(module.id),
    available: true,
    hasSettings: module.settings !== null,
  }));
  for (const id of enabled) {
    if (!internals.modules.has(id)) {
      states.push({
        moduleId: id,
        label: id,
        description: "This console no longer provides this module. Its settings and data are kept.",
        entitled: false,
        enabled: true,
        available: false,
        hasSettings: false,
      });
    }
  }
  return states;
}

/** Turns a module on or off in an App, keeping its settings either way (FR-018, FR-020). */
export async function setModuleEnabled(
  access: Access,
  input: { id: string; moduleId: string; enabled: boolean },
): Promise<AppModuleState> {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:manage", appRef(input.id));
  const module = internals.modules.get(input.moduleId);
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    // Locked, since the whole module list and settings are written back: two changes at once can't undo each other,
    // or a settings save made meanwhile (code review 2026-11-11, P1 #12).
    const app = await appRow(db, orgId, input.id, { lock: true });
    if (!app) throw notFound();
    const on = new Set(app.enabledModules);
    if (input.enabled) {
      if (!module) throw notFound();
      if (!(await entitledModules(db, internals, orgId)).has(module.id)) {
        throw invalidMessage(
          `Your org isn't licensed for ${module.label}. An Org Owner can add it from the license page.`,
        );
      }
      if (on.has(module.id)) return;
      // Feature 009: the App limit, and no new Apps while read-only (FR-033).
      if (module.licensed) await refuseOverAppLimit(db, orgId, module, app.id);
      on.add(module.id);
    } else {
      if (!on.has(input.moduleId)) return;
      on.delete(input.moduleId);
    }
    const config = { ...app.moduleConfig };
    if (input.enabled && module && config[module.id] === undefined) config[module.id] = defaultsFor(module);
    await db
      .update(apps)
      .set({ enabledModules: [...on].sort(), moduleConfig: config })
      .where(eq(apps.id, app.id));
    await recordChange(db, {
      action: input.enabled ? "platform:app:module-enabled" : "platform:app:module-disabled",
      orgId,
      appId: app.id,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::App",
      resourceId: app.id,
      details: { module: input.moduleId },
    });
  });
  const states = await listAppModules(access, { id: input.id });
  const state = states.find((candidate) => candidate.moduleId === input.moduleId);
  if (!state) throw notFound();
  return state;
}

async function settingsAccess(access: Access, internals: DirectoryInternals, input: { id: string; moduleId: string }) {
  const module = internals.modules.get(input.moduleId);
  const ref = appRef(input.id);
  const canManage = await access.check("platform:app:manage", ref);
  if (!canManage) {
    const canRead = module?.settings?.visibility === "readers" && (await access.check("platform:app:read", ref));
    if (!canRead) throw notFound();
  }
  return { module, canManage };
}

/** One module's settings tab: its JSON Schema for the form, the current values, and whether the caller may change them. */
export async function getModuleSettings(access: Access, input: { id: string; moduleId: string }) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  const { module, canManage } = await settingsAccess(access, internals, input);
  const app = await appRow(internals.db, orgId, input.id);
  if (!app || !module?.settings || !app.enabledModules.includes(module.id)) throw notFound();
  const values = (app.moduleConfig[module.id] as Record<string, unknown> | undefined) ?? defaultsFor(module);
  const stage = module.licensed ? await moduleStage(internals.db, orgId, module.id) : null;
  const readOnly = stage === "read-only" || stage === "locked";
  return {
    label: module.settings.label,
    jsonSchema: z.toJSONSchema(module.settings.schema, { unrepresentable: "any" }),
    values,
    base: settingsBase(app.moduleConfig[module.id]),
    canEdit: canManage && !readOnly,
  };
}

const saveInput = z.object({
  id: z.string(),
  moduleId: z.string(),
  settings: z.record(z.string(), z.unknown()),
  base: z.string().max(64),
});

/** Saves one module's settings after validating them with its schema (FR-019, SC-007). */
export async function saveModuleSettings(access: Access, input: z.input<typeof saveInput>) {
  const internals = directoryOfAccess(access);
  const orgId = orgOfAccess(access);
  await requireAllowed(actorFor(access), "platform:app:manage", appRef(String(input.id)));
  const data = parse(saveInput, input);
  const module = internals.modules.get(data.moduleId);
  if (!module?.settings) throw notFound();
  await refuseReadOnly(internals.db, module, orgId);
  const parsed = module.settings.schema.safeParse(data.settings);
  if (!parsed.success) throw invalidFields(parsed.error);
  const values = parsed.data as Record<string, unknown>;
  return internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const [app] = await db
      .select()
      .from(apps)
      .where(and(eq(apps.id, data.id), eq(apps.orgId, orgId), isNull(apps.removedAt)))
      .for("update");
    if (!app || !app.enabledModules.includes(module.id)) throw notFound();
    const previous = app.moduleConfig[module.id] as Record<string, unknown> | undefined;
    if (settingsBase(previous) !== data.base) throw stale();
    await db
      .update(apps)
      .set({ moduleConfig: { ...app.moduleConfig, [module.id]: values } })
      .where(eq(apps.id, app.id));
    // Compared with what the screen showed: the stored settings, or the module's defaults before the first save.
    const shown = previous ?? defaultsFor(module);
    const changed = [...new Set([...Object.keys(shown), ...Object.keys(values)])].filter(
      (key) => JSON.stringify(shown[key]) !== JSON.stringify(values[key]),
    );
    await recordChange(db, {
      action: "platform:app:module-settings-changed",
      orgId,
      appId: app.id,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::App",
      resourceId: app.id,
      // The changed fields' names only: values may be sensitive (data-model.md).
      details: { module: module.id, changed },
    });
    return { values, base: settingsBase(values) };
  });
}
