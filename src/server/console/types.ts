/**
 * What the console gives module pages (feature 007, contracts/console.md, "Module page props"). Module pages are server
 * components: they authorize each resource they read or change with `context.access` (constitution Principle II). The
 * page's own `action` is only the coarse gate the console checks before loading it.
 */
import "server-only";

import type { Access } from "../authz/access";

export type ConsoleContext = {
  /** Feature 004's access, scoped to the request's App. */
  access: Access;
  org: { id: string; slug: string; name: string };
  app: { id: string; slug: string; name: string };
  /** The module whose page this is. */
  module: string;
  /** An address inside this module in this App, such as href("notes/123"). */
  href(path: string): string;
};

export type SearchParams = Record<string, string | string[] | undefined>;

export type ModulePageProps = {
  context: ConsoleContext;
  params: Record<string, string | string[]>;
  searchParams: SearchParams;
};

/** Props for a module's org-level Admin pages, which belong to no App. */
export type ModuleAdminPageProps = Omit<ModulePageProps, "context"> & {
  context: Omit<ConsoleContext, "app">;
};

/** Props for the console's landing page, at `/{org}/{app}/home`. */
export type LandingPageProps = { context: Omit<ConsoleContext, "module"> };
