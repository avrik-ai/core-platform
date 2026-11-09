/**
 * One public component or widget (data-model.md, Catalog Entry). scripts/check-catalog.ts enforces these rules:
 * - `slug`: unique, kebab-case; also the playground route
 * - `summary`: non-empty
 * - `exports`: non-empty; every name must exist in the `./ui` barrel
 * - `examples`: at least one, and one per declared variant
 * - a `widget` also needs `loading`, `empty` and `error` examples
 */
export type CatalogCategory =
  | "actions"
  | "forms"
  | "navigation"
  | "overlays"
  | "feedback"
  | "layout"
  | "data-display"
  | "conversation";

export type CatalogOption = { name: string; type: string; description: string };

export type CatalogExample = {
  /** Unique within the entry. Together with the slug, it names the example in `app/_examples/registry.ts`. */
  title: string;
  /** The declared variant this example shows, if any. */
  variant?: string;
  /** The states this example shows, if any. */
  states?: ("loading" | "empty" | "error")[];
};

export type CatalogEntry = {
  slug: string;
  name: string;
  kind: "component" | "widget";
  category: CatalogCategory;
  summary: string;
  exports: string[];
  options: CatalogOption[];
  variants?: string[];
  examples: CatalogExample[];
};

export const CATEGORY_LABELS: Record<CatalogCategory, string> = {
  actions: "Actions",
  forms: "Forms and inputs",
  navigation: "Navigation",
  overlays: "Overlays and dialogs",
  feedback: "Feedback and status",
  layout: "Layout",
  "data-display": "Data display",
  conversation: "Conversation",
};
