/**
 * Built-in roles, their permission sets and the system policies (research R7, R12). Built-ins have deterministic ids,
 * so every console, the CLI and Go agree on them. The sync writes them under an advisory lock, as reference data, and
 * writes nothing when nothing changed; an older module version never overwrites a newer one.
 */
import "server-only";

import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { v5 } from "uuid";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { policies, roles } from "../../db/schema/access";
import {
  permissionSets,
  permissionSetVersions,
  rolePermissionSets as rolePermissionSetsTable,
} from "../../db/schema/authz";
import { moduleRegistry } from "../../db/schema/modules";
import { bindingOf, encryptPolicy, policyText } from "../trust/cipher";
import { keysOf } from "../trust/verify";
import { compileRule, SYSTEM_POLICY_TEXT, type SystemPolicyKey } from "./compiler";
import type { ActionLevel, BuiltInRoleDeclaration } from "./declarations";
import type { PermissionRule } from "./rules";
import { type AuthzDefinition, actionsInGroup, type DefinedModule } from "./schema";

const NAMESPACE = "4b1d0c4e-5d0a-4c3a-9a77-6d2f0f6c1a10";

export function builtinId(kind: "role" | "set" | "system", key: string): string {
  return v5(`core-platform:${kind}:${key}`, NAMESPACE);
}

export type BuiltIn = {
  key: string;
  moduleId: string;
  name: string;
  description: string;
  scope: "org" | "app" | "app_only";
  roleId: string;
  setId: string;
  rules: PermissionRule[];
};

const LEVEL_ROLES: { key: string; title: string; levels: ActionLevel[]; all?: boolean }[] = [
  { key: "owner", title: "Owner", levels: ["read", "write", "admin", "owner"], all: true },
  { key: "admin", title: "Admin", levels: ["read", "write", "admin"] },
  { key: "editor", title: "Editor", levels: ["read", "write"] },
  { key: "viewer", title: "Viewer", levels: ["read"] },
];

/** Rules allowing these actions, one rule per resource type. */
function rulesForActions(definition: AuthzDefinition, module: DefinedModule, actions: string[]): PermissionRule[] {
  const byType = new Map<string, Set<string>>();
  const expanded = actions.flatMap((id) => (definition.groups.has(id) ? actionsInGroup(definition, id) : [id]));
  for (const id of expanded) {
    const action = definition.actions.get(id);
    if (!action) continue;
    for (const type of action.resourceTypes) {
      const set = byType.get(`${action.module}/${type}`) ?? new Set<string>();
      set.add(id);
      byType.set(`${action.module}/${type}`, set);
    }
  }
  void module;
  return [...byType.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, ids]) => {
      const [moduleId, type] = key.split("/") as [string, string];
      return {
        effect: "allow" as const,
        module: moduleId,
        resourceType: type,
        actions: [...ids].sort(),
        scope: { kind: "assigned" as const },
        conditions: [],
      };
    });
}

function rulesForDeclared(
  definition: AuthzDefinition,
  module: DefinedModule,
  role: BuiltInRoleDeclaration,
): PermissionRule[] {
  if (role.allExcept) {
    return [
      {
        effect: "allow",
        module: "*",
        resourceType: "*",
        actions: "all",
        scope: { kind: "assigned" },
        conditions: [],
        ...(role.allExcept.length > 0 ? { except: [...role.allExcept].sort() } : {}),
      },
    ];
  }
  return rulesForActions(definition, module, role.actions);
}

/** Every built-in role the definition implies, with its one permission set's rules. */
export function builtInsOf(definition: AuthzDefinition): BuiltIn[] {
  const out: BuiltIn[] = [];
  for (const module of definition.modules.values()) {
    if (module.id !== "platform") {
      for (const level of LEVEL_ROLES) {
        const key = `${module.id}:${level.key}`;
        const rules: PermissionRule[] = level.all
          ? [...module.resourceTypes.values()].map((type) => ({
              effect: "allow" as const,
              module: module.id,
              resourceType: type.name,
              actions: "all" as const,
              scope: { kind: "assigned" as const },
              conditions: [],
            }))
          : rulesForActions(
              definition,
              module,
              [...definition.actions.values()]
                .filter((a) => a.module === module.id && level.levels.includes(a.level))
                .map((a) => a.id),
            );
        if (rules.length === 0) continue;
        out.push({
          key,
          moduleId: module.id,
          name: `${module.label} ${level.title}`,
          description: `${level.title} access to ${module.label}.`,
          scope: "app",
          roleId: builtinId("role", key),
          setId: builtinId("set", key),
          rules,
        });
      }
    }
    for (const [roleKey, role] of Object.entries(module.builtInRoles)) {
      const key = `${module.id}:${roleKey}`;
      out.push({
        key,
        moduleId: module.id,
        name: role.label,
        description: role.description,
        scope: role.scope ?? "app",
        roleId: builtinId("role", key),
        setId: builtinId("set", key),
        rules: rulesForDeclared(definition, module, role),
      });
    }
  }
  return out;
}

export const SYSTEM_POLICY_IDS: Record<SystemPolicyKey, string> = {
  "org-boundary": builtinId("system", "org-boundary"),
  "app-limit": builtinId("system", "app-limit"),
};

/** Key order doesn't matter when comparing rules. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => v.split(/[-+]/)[0]?.split(".").map(Number) ?? [];
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

function registryRow(definition: AuthzDefinition, module: DefinedModule) {
  return {
    actions: [...definition.actions.values()]
      .filter((action) => action.module === module.id)
      .map((action) => ({
        id: action.id,
        label: action.label,
        description: action.description,
        resourceTypes: action.resourceTypes,
        level: action.level,
        groups: action.parents,
      })),
    resourceTypes: [...module.resourceTypes.values()].map((type) => ({
      name: type.name,
      label: type.label,
      description: type.description,
      scope: type.scope,
      attributes: type.attributes,
      tags: type.tags,
    })),
  };
}

export type SyncResult = { changed: boolean };

/**
 * Writes the built-ins for these declarations (research R7). Idempotent: with nothing to change it only reads.
 * `summarize` gives a version's summary text.
 */
export async function syncBuiltIns(
  db: CorePlatformDatabase,
  definition: AuthzDefinition,
  summarize: (rules: PermissionRule[]) => string = () => "Built-in permissions.",
): Promise<SyncResult> {
  const builtIns = builtInsOf(definition);
  return db.transaction(async (tx) => {
    await tx.execute("select pg_advisory_xact_lock(hashtext('core_platform:builtin_sync'))");
    await tx.execute("select set_config('core_platform.builtin_sync', 'on', true)");
    let changed = false;

    // Modules whose newer version is already registered by another console keep their built-ins as they are.
    const skipModules = new Set<string>();
    const registered = await tx.select().from(moduleRegistry);
    for (const module of definition.modules.values()) {
      const existing = registered.find((row) => row.moduleId === module.id);
      const row = registryRow(definition, module);
      if (existing && compareSemver(existing.version, module.version) > 0) {
        skipModules.add(module.id);
        continue;
      }
      const same =
        existing &&
        existing.version === module.version &&
        stableJson(existing.actions) === stableJson(row.actions) &&
        stableJson(existing.resourceTypes) === stableJson(row.resourceTypes);
      if (same) continue;
      changed = true;
      if (existing) {
        await tx
          .update(moduleRegistry)
          .set({ version: module.version, actions: row.actions, resourceTypes: row.resourceTypes })
          .where(eq(moduleRegistry.id, existing.id));
      } else {
        await tx.insert(moduleRegistry).values({ id: newId(), moduleId: module.id, version: module.version, ...row });
      }
    }
    // Feature 012 (research R10): each extension's licensed feature is registered like a module, so license keys,
    // billing grants and the License and modules screen treat it as one. It has no actions or resource types of its own.
    for (const [feature, { version }] of definition.features) {
      const existing = registered.find((row) => row.moduleId === feature);
      if (existing?.kind === "extension" && existing.version === version) continue;
      changed = true;
      if (existing) {
        await tx.update(moduleRegistry).set({ version, kind: "extension" }).where(eq(moduleRegistry.id, existing.id));
      } else {
        await tx
          .insert(moduleRegistry)
          .values({ id: newId(), moduleId: feature, version, kind: "extension", actions: [], resourceTypes: [] });
      }
    }

    // Policy text is stored encrypted, bound to its record (docs/security.md); compared here as plain text.
    const keys = await keysOf(tx);
    const system = await tx.select().from(policies).where(isNotNull(policies.systemKey));
    for (const [key, text] of Object.entries(SYSTEM_POLICY_TEXT) as [SystemPolicyKey, string][]) {
      const existing = system.find((row) => row.systemKey === key);
      if (existing && policyText(keys, existing) === text) continue;
      changed = true;
      const binding = {
        id: existing?.id ?? SYSTEM_POLICY_IDS[key],
        orgId: null,
        kind: "static",
        permissionSetVersionId: null,
        ruleIndex: null,
        systemKey: key,
      };
      if (existing) {
        await tx
          .update(policies)
          .set({ cedarText: encryptPolicy(keys, bindingOf(existing), text) })
          .where(eq(policies.id, existing.id));
      } else {
        await tx.insert(policies).values({
          id: binding.id,
          orgId: null,
          kind: "static",
          cedarText: encryptPolicy(keys, binding, text),
          systemKey: key,
          description:
            key === "org-boundary" ? "Requests can't reach another org." : "Keys limited to one App work only there.",
        });
      }
    }

    const wanted = builtIns.filter((builtIn) => !skipModules.has(builtIn.moduleId));
    const setIds = wanted.map((builtIn) => builtIn.setId);
    const existingSets = setIds.length
      ? await tx
          .select()
          .from(permissionSets)
          .where(and(inArray(permissionSets.id, setIds), isNull(permissionSets.orgId)))
      : [];
    const currentVersions = setIds.length
      ? await tx
          .select({
            setId: permissionSetVersions.permissionSetId,
            version: permissionSetVersions.version,
            rules: permissionSetVersions.rules,
          })
          .from(permissionSetVersions)
          .where(inArray(permissionSetVersions.permissionSetId, setIds))
      : [];
    const existingRoles = wanted.length
      ? await tx
          .select()
          .from(roles)
          .where(
            inArray(
              roles.id,
              wanted.map((builtIn) => builtIn.roleId),
            ),
          )
      : [];
    const links = wanted.length
      ? await tx
          .select()
          .from(rolePermissionSetsTable)
          .where(
            inArray(
              rolePermissionSetsTable.roleId,
              wanted.map((b) => b.roleId),
            ),
          )
      : [];

    for (const builtIn of wanted) {
      const set = existingSets.find((row) => row.id === builtIn.setId);
      const current = set
        ? currentVersions.find((row) => row.setId === set.id && row.version === set.currentVersion)
        : undefined;
      const rulesChanged = !current || stableJson(current.rules) !== stableJson(builtIn.rules);
      if (!set) {
        changed = true;
        await tx.insert(permissionSets).values({
          id: builtIn.setId,
          orgId: null,
          kind: "role",
          name: builtIn.name,
          description: builtIn.description,
          moduleId: builtIn.moduleId,
          builtinKey: builtIn.key,
          currentVersion: 1,
        });
      } else if (set.name !== builtIn.name || set.description !== builtIn.description || set.removedAt) {
        changed = true;
        await tx
          .update(permissionSets)
          .set({ name: builtIn.name, description: builtIn.description, removedAt: null })
          .where(eq(permissionSets.id, set.id));
      }
      if (rulesChanged) {
        changed = true;
        const version = set ? set.currentVersion + 1 : 1;
        const versionId = newId();
        await tx.insert(permissionSetVersions).values({
          id: versionId,
          permissionSetId: builtIn.setId,
          orgId: null,
          version,
          rules: builtIn.rules,
          summary: summarize(builtIn.rules),
          authorType: "system",
          authorLabel: "core-platform",
        });
        await tx.insert(policies).values(
          builtIn.rules.map((rule, index) => {
            const id = newId();
            const binding = {
              id,
              orgId: null,
              kind: "static",
              permissionSetVersionId: versionId,
              ruleIndex: index,
              systemKey: null,
            };
            return {
              id,
              orgId: null,
              kind: "static" as const,
              cedarText: encryptPolicy(
                keys,
                binding,
                compileRule(definition, rule, { kind: "role", setId: builtIn.setId }),
              ),
              permissionSetVersionId: versionId,
              ruleIndex: index,
            };
          }),
        );
        if (set) await tx.update(permissionSets).set({ currentVersion: version }).where(eq(permissionSets.id, set.id));
      }

      const role = existingRoles.find((row) => row.id === builtIn.roleId);
      if (!role) {
        changed = true;
        await tx.insert(roles).values({
          id: builtIn.roleId,
          orgId: null,
          name: builtIn.name,
          description: builtIn.description,
          scope: builtIn.scope,
          moduleId: builtIn.moduleId,
          builtinKey: builtIn.key,
        });
      } else if (role.name !== builtIn.name || role.description !== builtIn.description) {
        changed = true;
        await tx
          .update(roles)
          .set({ name: builtIn.name, description: builtIn.description })
          .where(eq(roles.id, role.id));
      }
      if (!links.some((link) => link.roleId === builtIn.roleId && link.permissionSetId === builtIn.setId)) {
        changed = true;
        await tx
          .insert(rolePermissionSetsTable)
          .values({ roleId: builtIn.roleId, permissionSetId: builtIn.setId, orgId: null })
          .onConflictDoNothing();
      }
    }
    return { changed };
  });
}
