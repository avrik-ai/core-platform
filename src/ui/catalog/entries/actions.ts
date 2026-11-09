import type { CatalogEntry } from "../types.ts";

export const actionsEntries: CatalogEntry[] = [
  {
    slug: "button",
    name: "Button",
    kind: "component",
    category: "actions",
    summary: "Triggers an action or submits a form.",
    exports: ["Button", "buttonVariants"],
    options: [
      {
        name: "variant",
        type: '"default" | "outline" | "secondary" | "ghost" | "destructive" | "link"',
        description: "Visual emphasis.",
      },
      {
        name: "size",
        type: '"default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg"',
        description: "Control size. The default is 32 px tall.",
      },
      {
        name: "asChild",
        type: "boolean",
        description: "Render into the child element instead of a new one.",
      },
    ],
    variants: ["default", "outline", "secondary", "ghost", "destructive", "link"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Outline",
        variant: "outline",
      },
      {
        title: "Secondary",
        variant: "secondary",
      },
      {
        title: "Ghost",
        variant: "ghost",
      },
      {
        title: "Destructive",
        variant: "destructive",
      },
      {
        title: "Link",
        variant: "link",
      },
      {
        title: "Sizes",
      },
      {
        title: "With icon",
      },
      {
        title: "Disabled",
      },
    ],
  },
  {
    slug: "button-group",
    name: "Button group",
    kind: "component",
    category: "actions",
    summary: "Joins related buttons into one control.",
    exports: ["ButtonGroup", "ButtonGroupSeparator", "ButtonGroupText", "buttonGroupVariants"],
    options: [
      {
        name: "orientation",
        type: '"horizontal" | "vertical"',
        description: "Layout direction.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
      {
        title: "Vertical",
      },
    ],
  },
  {
    slug: "toggle",
    name: "Toggle",
    kind: "component",
    category: "actions",
    summary: "A button that stays on or off.",
    exports: ["Toggle", "toggleVariants"],
    options: [
      {
        name: "variant",
        type: '"default" | "outline"',
        description: "Visual style.",
      },
      {
        name: "size",
        type: '"default" | "sm" | "lg"',
        description: "Control size.",
      },
      {
        name: "pressed",
        type: "boolean",
        description: "Controlled on or off state.",
      },
    ],
    variants: ["default", "outline"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Outline",
        variant: "outline",
      },
    ],
  },
  {
    slug: "toggle-group",
    name: "Toggle group",
    kind: "component",
    category: "actions",
    summary: "A set of toggles with single or multiple selection.",
    exports: ["ToggleGroup", "ToggleGroupItem"],
    options: [
      {
        name: "type",
        type: '"single" | "multiple"',
        description: "How many items can be on.",
      },
      {
        name: "value",
        type: "string | string[]",
        description: "Controlled selection.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
