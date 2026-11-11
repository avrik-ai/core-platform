/** Helpers for feature 007's unit tests (task T004): module declarations to build consoles from. */
import type { ComponentType } from "react";

import type { ModuleDeclaration } from "../../../src/platform/module/define-module";
import type { AppModule } from "../../../src/server/directory/create-directory";
import type { ModuleAuthorization } from "../../../src/server/authz/declarations";

export const Icon: ComponentType<{ className?: string }> = () => null;
export const Page = () => null;
export const load = async () => ({ default: Page });

/** A small authorization declaration for module `id`, with read, write and admin actions on one resource type. */
export function authorizationFor(id: string, overrides: Partial<ModuleAuthorization> = {}): ModuleAuthorization {
  return {
    id,
    version: "1.0.0",
    label: id[0]?.toUpperCase() + id.slice(1),
    resourceTypes: {
      Item: { label: "Item", description: "An item." },
      Policy: { label: "Policy", description: "An org-wide setting.", scope: "org-or-app" },
    },
    actions: {
      [`${id}:item:read`]: { label: "View items", description: "Open items.", resourceType: "Item", level: "read" },
      [`${id}:item:write`]: { label: "Edit items", description: "Change items.", resourceType: "Item", level: "write" },
      [`${id}:settings:manage`]: {
        label: "Manage settings",
        description: "Change the module's org settings.",
        resourceType: "Policy",
        level: "admin",
      },
    },
    ...overrides,
  };
}

export function appFor(id: string, overrides: Partial<AppModule> = {}): AppModule {
  return { id, label: id[0]?.toUpperCase() + id.slice(1), description: `The ${id} module.`, ...overrides };
}

/** A valid declaration for module `id`, with two pages, a dashboard and an Admin item. */
export function fakeModule(id = "notes", overrides: Partial<ModuleDeclaration> = {}): ModuleDeclaration {
  return {
    authorization: authorizationFor(id),
    app: appFor(id),
    icon: Icon,
    nav: [{ label: "Items", page: "items", action: `${id}:item:read` }],
    pages: {
      items: { action: `${id}:item:read`, load },
      "items/[id]": { action: `${id}:item:read`, load },
      "items/new": { action: `${id}:item:write`, load },
    },
    dashboard: { action: `${id}:item:read`, load },
    admin: [{ label: "Retention", path: "retention", action: `${id}:settings:manage`, load }],
    ...overrides,
  };
}
