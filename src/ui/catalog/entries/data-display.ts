import type { CatalogEntry } from "../types.ts";

export const dataDisplayEntries: CatalogEntry[] = [
  {
    slug: "avatar",
    name: "Avatar",
    kind: "component",
    category: "data-display",
    summary: "Represents a person or team.",
    exports: ["Avatar", "AvatarImage", "AvatarFallback", "AvatarGroup", "AvatarGroupCount", "AvatarBadge"],
    options: [
      {
        name: "size",
        type: '"default" | "sm" | "lg"',
        description: "Size.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
      {
        title: "Group",
      },
    ],
  },
  {
    slug: "table",
    name: "Table",
    kind: "component",
    category: "data-display",
    summary: "A basic styled table. Use DataTable for interactive data.",
    exports: ["Table", "TableHeader", "TableBody", "TableFooter", "TableHead", "TableRow", "TableCell", "TableCaption"],
    options: [
      {
        name: "children",
        type: "ReactNode",
        description: "Content to display.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "chart",
    name: "Chart",
    kind: "component",
    category: "data-display",
    summary: "Recharts container styled with chart tokens. Use ChartCard for a complete widget.",
    exports: [
      "ChartContainer",
      "ChartTooltip",
      "ChartTooltipContent",
      "ChartLegend",
      "ChartLegendContent",
      "ChartStyle",
    ],
    options: [
      {
        name: "config",
        type: "ChartConfig",
        description: "Series labels and colors.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "code-block",
    name: "Code block",
    kind: "component",
    category: "data-display",
    summary: "Shows code with a header and copy button.",
    exports: [
      "CodeBlock",
      "CodeBlockHeader",
      "CodeBlockTitle",
      "CodeBlockActions",
      "CodeBlockCopyButton",
      "CodeBlockContent",
      "CodeBlockLine",
      "CodeBlockFooter",
    ],
    options: [
      {
        name: "variant",
        type: '"default" | "destructive"',
        description: "Visual style.",
      },
      {
        name: "size",
        type: '"default" | "sm"',
        description: "Density.",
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
    slug: "kbd",
    name: "Keyboard key",
    kind: "component",
    category: "data-display",
    summary: "Shows a keyboard shortcut.",
    exports: ["Kbd", "KbdGroup"],
    options: [
      {
        name: "children",
        type: "ReactNode",
        description: "Content to display.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
