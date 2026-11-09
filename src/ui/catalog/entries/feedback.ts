import type { CatalogEntry } from "../types.ts";

export const feedbackEntries: CatalogEntry[] = [
  {
    slug: "alert",
    name: "Alert",
    kind: "component",
    category: "feedback",
    summary: "A prominent inline message.",
    exports: ["Alert", "AlertTitle", "AlertDescription", "AlertAction"],
    options: [
      {
        name: "variant",
        type: '"default" | "destructive"',
        description: "Visual emphasis.",
      },
    ],
    variants: ["default", "destructive"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Destructive",
        variant: "destructive",
      },
    ],
  },
  {
    slug: "progress",
    name: "Progress",
    kind: "component",
    category: "feedback",
    summary: "Shows how far a task has run.",
    exports: ["Progress"],
    options: [
      {
        name: "value",
        type: "number",
        description: "Percent complete.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "skeleton",
    name: "Skeleton",
    kind: "component",
    category: "feedback",
    summary: "A placeholder shown while content loads.",
    exports: ["Skeleton"],
    options: [
      {
        name: "className",
        type: "string",
        description: "Sets its size.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "spinner",
    name: "Spinner",
    kind: "component",
    category: "feedback",
    summary: "An indicator for indeterminate loading.",
    exports: ["Spinner"],
    options: [
      {
        name: "className",
        type: "string",
        description: "Sets its size.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "sonner",
    name: "Toast",
    kind: "component",
    category: "feedback",
    summary: "Brief notifications. Mount Toaster once, then call toast().",
    exports: ["Toaster", "toast"],
    options: [
      {
        name: "position",
        type: "string",
        description: "Where toasts appear, set on Toaster.",
      },
      {
        name: "toast(message)",
        type: "function",
        description: "Shows a toast.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "empty",
    name: "Empty",
    kind: "component",
    category: "feedback",
    summary: "Explains that a view has nothing to show.",
    exports: ["Empty", "EmptyHeader", "EmptyTitle", "EmptyDescription", "EmptyContent", "EmptyMedia"],
    options: [
      {
        name: "variant",
        type: '"default" | "icon"',
        description: "Media style, set on EmptyMedia.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
      {
        title: "Icon",
      },
    ],
  },
  {
    slug: "badge",
    name: "Badge",
    kind: "component",
    category: "feedback",
    summary: "A compact label for a status or category.",
    exports: ["Badge", "badgeVariants"],
    options: [
      {
        name: "variant",
        type: '"default" | "secondary" | "destructive" | "outline" | "ghost" | "link"',
        description: "Visual style.",
      },
      {
        name: "asChild",
        type: "boolean",
        description: "Render into the child element instead of a new one.",
      },
    ],
    variants: ["default", "secondary", "destructive", "outline", "ghost", "link"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Secondary",
        variant: "secondary",
      },
      {
        title: "Destructive",
        variant: "destructive",
      },
      {
        title: "Outline",
        variant: "outline",
      },
      {
        title: "Ghost",
        variant: "ghost",
      },
      {
        title: "Link",
        variant: "link",
      },
    ],
  },
];
