/**
 * The combined definition (research R6): every declared module, its resource types, actions and groups, the action
 * hierarchy, and the Cedar schema every generated policy is validated against. Built once per
 * createCorePlatformAuthz. Invalid declarations throw, naming the module and the problem (FR-019).
 */
import "server-only";

import { ExtensionDeclarationError } from "../extensions/errors";
import type { ActionUse, Extension, RuleKind } from "../extensions/types";
import {
  type ActionLevel,
  type BuiltInRoleDeclaration,
  type EventDeclaration,
  type ModuleAuthorization,
  PLATFORM_AUTHORIZATION,
  type ResourceTypeDeclaration,
} from "./declarations";

const MODULE_ID = /^[a-z][a-z0-9-]{0,62}$/;
const TYPE_NAME = /^[A-Z][A-Za-z0-9]{0,62}$/;
const ATTRIBUTE_NAME = /^[a-z][A-Za-z0-9]{0,62}$/;

export type DefinedResourceType = {
  module: string;
  name: string;
  /** "insights::DataSource", or "platform::Org" and "platform::App". */
  cedarType: string;
  label: string;
  description: string;
  scope: "app" | "org-or-app";
  attributes: Record<string, { label: string; description?: string; values?: { value: string; label: string }[] }>;
  tags: boolean;
};

export type DefinedAction = {
  id: string;
  module: string;
  label: string;
  description: string;
  /** Resource type names in the module. */
  resourceTypes: string[];
  level: ActionLevel;
  /** Direct parents: the resource type groups and declared groups. */
  parents: string[];
  /** Feature 012: set for actions an extension declares, with its licensed feature and what the action is for. */
  extension?: { id: string; feature: string | null; use: ActionUse };
};

export type DefinedGroup = {
  id: string;
  module: string;
  label: string;
  description: string;
  /** The module group for type groups; nothing for the module group. */
  parents: string[];
  /** For a type group, the resource type it covers. */
  resourceType?: string;
};

/** A declared module event (feature 011). */
export type DefinedEvent = {
  id: string;
  module: string;
  label: string;
  description: string;
  /** Cedar type names, such as "insights::DataSource". Empty: the event is about no resource. */
  resourceTypes: string[];
};

export type DefinedModule = {
  id: string;
  version: string;
  label: string;
  namespace: string;
  resourceTypes: Map<string, DefinedResourceType>;
  builtInRoles: Record<string, BuiltInRoleDeclaration>;
  declaration: ModuleAuthorization;
};

export type AuthzDefinition = {
  modules: Map<string, DefinedModule>;
  actions: Map<string, DefinedAction>;
  groups: Map<string, DefinedGroup>;
  /** Module events by action (feature 011). */
  events: Map<string, DefinedEvent>;
  /** Every Cedar resource type, "insights::DataSource" → its definition. */
  resourceTypesByCedar: Map<string, DefinedResourceType>;
  /** Feature 012: the condition kinds extensions register, by kind. */
  ruleKinds: Map<string, RuleKind>;
  /** Feature 012: the licensed feature of each kind's extension, for kinds whose extension has one. */
  ruleKindFeatures: Map<string, string>;
  /** Feature 012: extensions' licensed features, by feature id, such as "enterprise". */
  features: Map<string, { extension: string; version: string }>;
  /** Cedar's JSON schema form. */
  schema: Record<string, unknown>;
};

export class AuthzDeclarationError extends Error {
  constructor(module: string, problem: string) {
    super(`Authorization declaration for module "${module}": ${problem}`);
    this.name = "AuthzDeclarationError";
  }
}

export function namespaceOf(moduleId: string): string {
  return moduleId.replaceAll("-", "_");
}

export function cedarTypeOf(moduleId: string, typeName: string): string {
  return `${namespaceOf(moduleId)}::${typeName}`;
}

export function typeGroupId(moduleId: string, typeName: string): string {
  return `${moduleId}:${typeName.toLowerCase()}:*`;
}

export function moduleGroupId(moduleId: string): string {
  return `${moduleId}:*`;
}

const LEVELS: ActionLevel[] = ["read", "write", "admin", "owner"];

function checkModule(declaration: ModuleAuthorization) {
  const id = declaration.id;
  if (!MODULE_ID.test(id)) throw new AuthzDeclarationError(id, "the id must be lowercase letters, digits and hyphens");
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(declaration.version)) {
    throw new AuthzDeclarationError(id, `version "${declaration.version}" isn't a semantic version`);
  }
  if (!declaration.label?.trim()) throw new AuthzDeclarationError(id, "a label is required");
  for (const [name, type] of Object.entries(declaration.resourceTypes)) {
    if (!TYPE_NAME.test(name)) throw new AuthzDeclarationError(id, `resource type "${name}" must be PascalCase`);
    if (!type.label?.trim()) throw new AuthzDeclarationError(id, `resource type "${name}" needs a label`);
    for (const attribute of Object.keys(type.attributes ?? {})) {
      if (!ATTRIBUTE_NAME.test(attribute) || attribute === "createdBy") {
        throw new AuthzDeclarationError(id, `attribute "${attribute}" of "${name}" isn't a valid attribute name`);
      }
    }
  }
}

/**
 * Combines the platform's declaration and the modules' into one definition. Throws AuthzDeclarationError for a
 * clash or an invalid declaration (FR-019).
 */
export function buildDefinition(
  modules: ModuleAuthorization[],
  extensions: readonly Extension[] = [],
): AuthzDefinition {
  const declarations = [platformWith(extensions), ...modules];
  const definition: AuthzDefinition = {
    modules: new Map(),
    actions: new Map(),
    groups: new Map(),
    events: new Map(),
    resourceTypesByCedar: new Map(),
    ruleKinds: new Map(),
    ruleKindFeatures: new Map(),
    features: new Map(),
    schema: {},
  };
  for (const extension of extensions) {
    if (extension.feature) {
      if (definition.features.has(extension.feature)) {
        throw new ExtensionDeclarationError(
          extension.id,
          `the licensed feature "${extension.feature}" is declared twice`,
        );
      }
      definition.features.set(extension.feature, { extension: extension.id, version: extension.version });
    }
    for (const kind of extension.ruleKinds) {
      if (definition.ruleKinds.has(kind.kind)) {
        throw new ExtensionDeclarationError(extension.id, `the rule kind "${kind.kind}" is declared twice`);
      }
      definition.ruleKinds.set(kind.kind, kind);
      if (extension.feature) definition.ruleKindFeatures.set(kind.kind, extension.feature);
    }
  }
  for (const declaration of declarations) {
    checkModule(declaration);
    if (definition.modules.has(declaration.id)) {
      throw new AuthzDeclarationError(declaration.id, "two modules have this id");
    }
    const namespace = namespaceOf(declaration.id);
    const resourceTypes = new Map<string, DefinedResourceType>();
    for (const [name, type] of Object.entries(declaration.resourceTypes)) {
      const defined = defineType(declaration.id, name, type);
      resourceTypes.set(name, defined);
      definition.resourceTypesByCedar.set(defined.cedarType, defined);
    }
    definition.modules.set(declaration.id, {
      id: declaration.id,
      version: declaration.version,
      label: declaration.label,
      namespace,
      resourceTypes,
      builtInRoles: declaration.builtInRoles ?? {},
      declaration,
    });

    const moduleGroup = moduleGroupId(declaration.id);
    addGroup(definition, declaration.id, {
      id: moduleGroup,
      module: declaration.id,
      label: `Everything in ${declaration.label}`,
      description: `Every ${declaration.label} action, including ones added later.`,
      parents: [],
    });
    for (const type of resourceTypes.values()) {
      addGroup(definition, declaration.id, {
        id: typeGroupId(declaration.id, type.name),
        module: declaration.id,
        label: `All actions on ${type.label.toLowerCase()}s`,
        description: `Every action on ${type.label.toLowerCase()}s, including ones added later.`,
        parents: [moduleGroup],
        resourceType: type.name,
      });
    }
    for (const [actionId, action] of Object.entries(declaration.actions)) {
      if (!actionId.startsWith(`${declaration.id}:`) || actionId.endsWith(":*") || !/^[a-z0-9:-]+$/.test(actionId)) {
        throw new AuthzDeclarationError(
          declaration.id,
          `action "${actionId}" must be named "${declaration.id}:<type>:<verb>"`,
        );
      }
      if (definition.actions.has(actionId) || definition.groups.has(actionId)) {
        throw new AuthzDeclarationError(declaration.id, `action "${actionId}" is declared twice`);
      }
      const types = Array.isArray(action.resourceType) ? action.resourceType : [action.resourceType];
      for (const type of types) {
        if (!resourceTypes.has(type)) {
          throw new AuthzDeclarationError(
            declaration.id,
            `action "${actionId}" names resource type "${type}", which isn't declared`,
          );
        }
      }
      if (!LEVELS.includes(action.level)) {
        throw new AuthzDeclarationError(
          declaration.id,
          `action "${actionId}" has an unknown level "${String(action.level)}"`,
        );
      }
      definition.actions.set(actionId, {
        id: actionId,
        module: declaration.id,
        label: action.label,
        description: action.description,
        resourceTypes: types,
        level: action.level,
        parents: types.map((type) => typeGroupId(declaration.id, type)),
      });
    }
    for (const [groupId, group] of Object.entries(declaration.groups ?? {})) {
      if (!groupId.startsWith(`${declaration.id}:`)) {
        throw new AuthzDeclarationError(declaration.id, `group "${groupId}" must start with "${declaration.id}:"`);
      }
      addGroup(definition, declaration.id, {
        id: groupId,
        module: declaration.id,
        label: group.label,
        description: group.description,
        parents: [moduleGroup],
      });
      for (const member of group.actions) {
        const action = definition.actions.get(member);
        if (!action || action.module !== declaration.id) {
          throw new AuthzDeclarationError(
            declaration.id,
            `group "${groupId}" names action "${member}", which isn't declared`,
          );
        }
        action.parents.push(groupId);
      }
    }
    for (const [key, role] of Object.entries(declaration.builtInRoles ?? {})) {
      for (const member of role.actions) {
        if (!definition.actions.has(member) && !definition.groups.has(member)) {
          throw new AuthzDeclarationError(
            declaration.id,
            `built-in role "${key}" names action "${member}", which isn't declared`,
          );
        }
      }
      for (const member of role.allExcept ?? []) {
        if (!definition.actions.has(member)) {
          throw new AuthzDeclarationError(
            declaration.id,
            `built-in role "${key}" excludes action "${member}", which isn't declared`,
          );
        }
      }
      if (role.allExcept && declaration.id !== "platform") {
        throw new AuthzDeclarationError(
          declaration.id,
          `built-in role "${key}": only the platform may declare "everything" roles`,
        );
      }
    }
  }
  // Events last, so they're checked against every module's actions and groups, whichever module comes first.
  for (const declaration of declarations) {
    for (const [eventId, event] of Object.entries(declaration.events ?? {})) {
      defineEvent(definition, declaration.id, eventId, event);
    }
  }
  for (const extension of extensions) {
    for (const [actionId, action] of Object.entries(extension.authorization.actions)) {
      const defined = definition.actions.get(actionId);
      if (defined) defined.extension = { id: extension.id, feature: extension.feature, use: action.use };
    }
  }
  definition.schema = cedarSchema(definition);
  return definition;
}

/**
 * The platform's declaration with the extensions' actions added (feature 012, research R3). Signed extensions may
 * declare `platform:` actions; each joins the built-in roles it names, and Org Owner and Org Admin get it through their
 * "everything" rules. A clash with the platform or another extension, or an unknown role, is refused.
 */
function platformWith(extensions: readonly Extension[]): ModuleAuthorization {
  if (extensions.length === 0) return PLATFORM_AUTHORIZATION;
  const actions: ModuleAuthorization["actions"] = { ...PLATFORM_AUTHORIZATION.actions };
  const owners = new Map<string, string>(Object.keys(actions).map((id) => [id, "the platform"]));
  const roles: NonNullable<ModuleAuthorization["builtInRoles"]> = Object.fromEntries(
    Object.entries(PLATFORM_AUTHORIZATION.builtInRoles ?? {}).map(([key, role]) => [
      key,
      { ...role, actions: [...role.actions] },
    ]),
  );
  for (const extension of extensions) {
    for (const [actionId, action] of Object.entries(extension.authorization.actions)) {
      const owner = owners.get(actionId);
      if (owner) {
        throw new ExtensionDeclarationError(extension.id, `the action "${actionId}" is also declared by ${owner}`);
      }
      owners.set(actionId, `the extension "${extension.id}"`);
      const { use: _use, roles: members, ...declared } = action;
      actions[actionId] = declared;
      for (const key of members ?? []) {
        const role = roles[key];
        if (!role) {
          throw new ExtensionDeclarationError(
            extension.id,
            `the action "${actionId}" names the built-in role "${key}", which the platform doesn't declare`,
          );
        }
        if (!role.allExcept) role.actions.push(actionId);
      }
    }
  }
  return { ...PLATFORM_AUTHORIZATION, actions, builtInRoles: roles };
}

function defineEvent(definition: AuthzDefinition, moduleId: string, eventId: string, event: EventDeclaration) {
  if (
    !eventId.startsWith(`${moduleId}:`) ||
    eventId.endsWith(":*") ||
    !/^[a-z0-9:-]+$/.test(eventId) ||
    eventId.length > 200
  ) {
    throw new AuthzDeclarationError(
      moduleId,
      `event "${eventId}" must be named "${moduleId}:<noun>:<verb>", in at most 200 characters`,
    );
  }
  if (definition.actions.has(eventId) || definition.groups.has(eventId)) {
    throw new AuthzDeclarationError(moduleId, `event "${eventId}" has the name of an action or group`);
  }
  if (definition.events.has(eventId)) {
    throw new AuthzDeclarationError(moduleId, `event "${eventId}" is declared twice`);
  }
  const label = event.label?.trim() ?? "";
  if (label.length < 1 || label.length > 100) {
    throw new AuthzDeclarationError(moduleId, `event "${eventId}" needs a label of 1 to 100 characters`);
  }
  const description = event.description?.trim() ?? "";
  if (description.length < 1 || description.length > 500) {
    throw new AuthzDeclarationError(moduleId, `event "${eventId}" needs a description of 1 to 500 characters`);
  }
  const module = definition.modules.get(moduleId) as DefinedModule;
  const names = event.resourceType === undefined ? [] : [event.resourceType].flat();
  const resourceTypes = names.map((name) => {
    const type = module.resourceTypes.get(name);
    if (!type) {
      throw new AuthzDeclarationError(
        moduleId,
        `event "${eventId}" names resource type "${name}", which isn't declared`,
      );
    }
    return type.cedarType;
  });
  definition.events.set(eventId, { id: eventId, module: moduleId, label, description, resourceTypes });
}

function defineType(moduleId: string, name: string, type: ResourceTypeDeclaration): DefinedResourceType {
  return {
    module: moduleId,
    name,
    cedarType: cedarTypeOf(moduleId, name),
    label: type.label,
    description: type.description,
    scope: type.scope ?? "app",
    attributes: type.attributes ?? {},
    tags: type.tags ?? true,
  };
}

function addGroup(definition: AuthzDefinition, moduleId: string, group: DefinedGroup) {
  if (definition.groups.has(group.id) || definition.actions.has(group.id)) {
    throw new AuthzDeclarationError(moduleId, `group "${group.id}" is declared twice`);
  }
  definition.groups.set(group.id, group);
}

/** Every ancestor of an action or group, nearest first. */
export function ancestorsOf(definition: AuthzDefinition, id: string): string[] {
  const seen = new Set<string>();
  const queue = [...(definition.actions.get(id)?.parents ?? definition.groups.get(id)?.parents ?? [])];
  while (queue.length > 0) {
    const next = queue.shift() as string;
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...(definition.groups.get(next)?.parents ?? []));
  }
  return [...seen];
}

/** The actions a group covers, now. */
export function actionsInGroup(definition: AuthzDefinition, groupId: string): string[] {
  return [...definition.actions.values()]
    .filter((action) => ancestorsOf(definition, action.id).includes(groupId))
    .map((action) => action.id);
}

/**
 * Cedar's JSON schema (research R6). Platform types live in the "platform" namespace with every action; each module's
 * resource types live in a namespace named after the module.
 */
function cedarSchema(definition: AuthzDefinition): Record<string, unknown> {
  const platformTypes: Record<string, unknown> = {
    PermissionSet: { shape: { type: "Record", attributes: {} } },
    Role: { memberOfTypes: ["PermissionSet"], shape: { type: "Record", attributes: {} } },
    Team: { memberOfTypes: ["Role"], shape: { type: "Record", attributes: {} } },
    User: { memberOfTypes: ["Team", "Role"], shape: { type: "Record", attributes: {} } },
    ServiceAccount: { memberOfTypes: ["Role"], shape: { type: "Record", attributes: {} } },
    Org: { shape: { type: "Record", attributes: {} } },
    App: { memberOfTypes: ["Org"], shape: { type: "Record", attributes: {} } },
  };
  const schema: Record<string, { entityTypes: Record<string, unknown>; actions: Record<string, unknown> }> = {
    platform: { entityTypes: platformTypes, actions: {} },
  };
  for (const module of definition.modules.values()) {
    if (module.id === "platform") continue;
    const entityTypes: Record<string, unknown> = {};
    for (const type of module.resourceTypes.values()) {
      const attributes: Record<string, unknown> = {
        createdBy: { type: "Entity", name: "platform::User", required: false },
      };
      for (const attribute of Object.keys(type.attributes)) attributes[attribute] = { type: "String", required: false };
      entityTypes[type.name] = {
        memberOfTypes: type.scope === "org-or-app" ? ["platform::App", "platform::Org"] : ["platform::App"],
        shape: { type: "Record", attributes },
        ...(type.tags ? { tags: { type: "String" } } : {}),
      };
    }
    schema[module.namespace] = { entityTypes, actions: {} };
  }
  const context = {
    type: "Record",
    attributes: {
      org: { type: "Entity", name: "platform::Org" },
      credentialApp: { type: "Entity", name: "platform::App", required: false },
    },
  };
  const actions = (schema.platform as { actions: Record<string, unknown> }).actions;
  for (const group of definition.groups.values()) {
    actions[group.id] = { memberOf: group.parents.map((id) => ({ id })) };
  }
  for (const action of definition.actions.values()) {
    const module = definition.modules.get(action.module) as DefinedModule;
    actions[action.id] = {
      memberOf: action.parents.map((id) => ({ id })),
      appliesTo: {
        principalTypes: ["platform::User", "platform::ServiceAccount"],
        resourceTypes: action.resourceTypes.map(
          (name) => (module.resourceTypes.get(name) as DefinedResourceType).cedarType,
        ),
        context,
      },
    };
  }
  return schema;
}
