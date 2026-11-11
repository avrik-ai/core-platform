/**
 * defineModule (feature 007, contracts/console.md, research R9): one product's contribution to a console. It takes
 * feature 004's authorization declaration and feature 005's App module unchanged (FR-002), and adds what the shell
 * needs: an icon, an accent, navigation, pages, one dashboard, Admin items and an optional custom settings tab.
 *
 * It only checks and returns data, so manifests can import it on the server. Checks that need every module (unknown
 * actions, clashes between modules) are createConsole's.
 */
import type { ComponentType } from "react";

import type { ModuleAuthorization } from "../../server/authz/declarations";
import type { ModuleAdminPageProps, ModulePageProps } from "../../server/console/types";
import type { AppModule } from "../../server/directory/create-directory";
import type { ModuleSettingsTabProps } from "../directory/app-settings-screen";
import { type CompiledPattern, compilePattern, PatternError, patternsClash } from "./match";

/** A mistake in a module or console declaration. It names the module, or null for the console itself. */
export class ConsoleDeclarationError extends Error {
  readonly module: string | null;
  readonly problem: string;

  constructor(module: string | null, problem: string) {
    super(module ? `Module "${module}": ${problem}` : `Console: ${problem}`);
    this.name = "ConsoleDeclarationError";
    this.module = module;
    this.problem = problem;
  }
}

/** Loads a page lazily, so opening one module's page loads no other module's pages (FR-005, research R3). */
export type Loader<P> = () => Promise<{ default: ComponentType<P> }>;
export type IconComponent = ComponentType<{ className?: string }>;

export type ModuleNavItem = { label: string; icon?: IconComponent; page: string; action: string };

export type ModulePage = {
  /** Checked at the App before the page loads. */
  action: string;
  load: Loader<ModulePageProps>;
  /** The last breadcrumb and the page title. Defaults to the nav label that opens the page. */
  title?: string | ((props: ModulePageProps) => Promise<string>);
};

export type ModuleDashboard = { action: string; label?: string; load: Loader<ModulePageProps> };

export type ModuleAdminItem = { label: string; path: string; action: string; load: Loader<ModuleAdminPageProps> };

export type ModuleDeclaration = {
  /** Feature 004's defineModuleAuthorization(...) result, unchanged. Gives the id, version and label. */
  authorization: ModuleAuthorization;
  /** Feature 005's defineAppModule(...) result, unchanged. Gives the description, license and settings. */
  app?: AppModule | undefined;
  icon: IconComponent;
  /** "#rrggbb". Applied to the module's nav entry only, with a contrast fallback. */
  accent?: `#${string}` | undefined;
  nav?: ModuleNavItem[] | undefined;
  /** Keyed by pattern: "notes", "notes/[id]", "files/[...rest]". */
  pages?: Record<string, ModulePage> | undefined;
  dashboard?: ModuleDashboard | undefined;
  /** Org-level pages in the module's own Admin group. */
  admin?: ModuleAdminItem[] | undefined;
  /** A "use client" component used instead of feature 005's generic settings form. Needs `app.settings`. */
  settingsTab?: ComponentType<ModuleSettingsTabProps> | undefined;
  /**
   * Feature 009 (FR-021): what the upgrade screen says about getting this paid module. Allowed only on modules with
   * `license.required`.
   */
  upgrade?: ModuleUpgrade | undefined;
};

export type ModuleUpgrade = {
  /** Up to 500 characters, shown on the upgrade screen. */
  text?: string;
  /** An https URL, or a path in this console starting with "/". */
  href?: string;
  /** The link's text. Default "Learn more". */
  label?: string;
};

export type CompiledModulePage = CompiledPattern & ModulePage;
export type CompiledAdminItem = CompiledPattern & ModuleAdminItem;

export type Module = Readonly<
  Omit<ModuleDeclaration, "nav" | "pages" | "admin"> & {
    id: string;
    label: string;
    version: string;
    description: string;
    license: { required: true } | undefined;
    nav: readonly ModuleNavItem[];
    pages: readonly CompiledModulePage[];
    admin: readonly CompiledAdminItem[];
  }
>;

/** Module ids that would shadow the shell's own App segments (research R4). */
export const RESERVED_MODULE_IDS = ["home", "settings", "m"] as const;

/** The App settings' built-in tabs, at /{org}/{app}/settings/{tab}, where a module's own settings tab would also be. */
const BUILT_IN_SETTINGS_TABS = ["general", "members", "modules"] as const;

const HEX = /^#[0-9a-fA-F]{6}$/;

function compileAll<T extends object>(module: string, kind: string, entries: [string, T][]): (CompiledPattern & T)[] {
  const compiled = entries.map(([source, value]) => {
    try {
      return { ...value, ...compilePattern(source) };
    } catch (error) {
      if (error instanceof PatternError) throw new ConsoleDeclarationError(module, error.message);
      throw error;
    }
  });
  for (let i = 0; i < compiled.length; i++) {
    for (let j = i + 1; j < compiled.length; j++) {
      const [a, b] = [compiled[i] as CompiledPattern, compiled[j] as CompiledPattern];
      if (patternsClash(a, b)) {
        throw new ConsoleDeclarationError(module, `the ${kind} ${a.source} and ${b.source} match the same addresses.`);
      }
    }
  }
  return compiled;
}

export function defineModule(declaration: ModuleDeclaration): Module {
  const { authorization, app } = declaration;
  const id = authorization.id;
  if (!id) throw new ConsoleDeclarationError(null, "a module's authorization declaration has no id.");
  if ((RESERVED_MODULE_IDS as readonly string[]).includes(id)) {
    throw new ConsoleDeclarationError(id, `"${id}" is reserved by the console's addresses; choose another module id.`);
  }
  if (app && app.id !== id) {
    throw new ConsoleDeclarationError(id, `its App declaration is for module "${app.id}", not "${id}".`);
  }
  if (declaration.accent !== undefined && !HEX.test(declaration.accent)) {
    throw new ConsoleDeclarationError(id, `the accent ${JSON.stringify(declaration.accent)} isn't a #rrggbb color.`);
  }
  if (app?.settings && (BUILT_IN_SETTINGS_TABS as readonly string[]).includes(id)) {
    throw new ConsoleDeclarationError(
      id,
      `its settings tab would be at /settings/${id}, which is the App settings' own ${id} tab; choose another module id.`,
    );
  }
  if (declaration.settingsTab && !app?.settings) {
    throw new ConsoleDeclarationError(id, "a custom settings tab needs settings declared in its App declaration.");
  }
  const { upgrade } = declaration;
  if (upgrade) {
    if (app?.license?.required !== true)
      throw new ConsoleDeclarationError(
        id,
        "upgrade text is only for paid modules: declare license: { required: true }.",
      );
    if (upgrade.text !== undefined && (upgrade.text.trim() === "" || upgrade.text.length > 500))
      throw new ConsoleDeclarationError(id, "the upgrade text must be 1 to 500 characters.");
    const path = upgrade.href?.startsWith("/") && !upgrade.href.startsWith("//");
    if (upgrade.href !== undefined && !path && !/^https:\/\/[^\s]+$/.test(upgrade.href))
      throw new ConsoleDeclarationError(id, "the upgrade link must be an https URL, or a path in this console.");
    if (upgrade.label !== undefined && (upgrade.label.trim() === "" || upgrade.label.length > 60))
      throw new ConsoleDeclarationError(id, "the upgrade link's label must be 1 to 60 characters.");
  }

  const pages = compileAll(id, "pages", Object.entries(declaration.pages ?? {}));
  const admin = compileAll(
    id,
    "Admin items",
    (declaration.admin ?? []).map((item): [string, ModuleAdminItem] => [item.path, item]),
  );
  const nav = declaration.nav ?? [];
  for (const item of nav) {
    if (!pages.some((page) => page.source === item.page)) {
      throw new ConsoleDeclarationError(
        id,
        `the nav item "${item.label}" opens the page "${item.page}", which isn't declared.`,
      );
    }
  }

  return {
    ...declaration,
    id,
    label: app?.label ?? authorization.label,
    version: authorization.version,
    description: app?.description ?? "",
    license: app?.license,
    ...(upgrade ? { upgrade: { ...upgrade, label: upgrade.label ?? "Learn more" } } : {}),
    nav,
    pages,
    admin,
  };
}
