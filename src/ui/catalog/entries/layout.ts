import type { CatalogEntry } from "../types.ts";

export const layoutEntries: CatalogEntry[] = [
  {
    slug: "accordion",
    name: "Accordion",
    kind: "component",
    category: "layout",
    summary: "Sections that expand and collapse.",
    exports: ["Accordion", "AccordionItem", "AccordionTrigger", "AccordionContent"],
    options: [
      {
        name: "type",
        type: '"single" | "multiple"',
        description: "How many can be open.",
      },
      {
        name: "collapsible",
        type: "boolean",
        description: "Allow closing the open section.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "aspect-ratio",
    name: "Aspect ratio",
    kind: "component",
    category: "layout",
    summary: "Keeps content at a fixed ratio.",
    exports: ["AspectRatio"],
    options: [
      {
        name: "ratio",
        type: "number",
        description: "Width divided by height.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "card",
    name: "Card",
    kind: "component",
    category: "layout",
    summary: "A bordered container for related content.",
    exports: ["Card", "CardHeader", "CardFooter", "CardTitle", "CardAction", "CardDescription", "CardContent"],
    options: [
      {
        name: "size",
        type: '"default" | "sm"',
        description: "Padding density.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "carousel",
    name: "Carousel",
    kind: "component",
    category: "layout",
    summary: "Scrolls through items one at a time.",
    exports: ["Carousel", "CarouselContent", "CarouselItem", "CarouselPrevious", "CarouselNext", "useCarousel"],
    options: [
      {
        name: "orientation",
        type: '"horizontal" | "vertical"',
        description: "Scroll direction.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "collapsible",
    name: "Collapsible",
    kind: "component",
    category: "layout",
    summary: "Shows and hides one section.",
    exports: ["Collapsible", "CollapsibleTrigger", "CollapsibleContent"],
    options: [
      {
        name: "open",
        type: "boolean",
        description: "Controlled open state.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "resizable",
    name: "Resizable panels",
    kind: "component",
    category: "layout",
    summary: "Panels that people can resize.",
    exports: ["ResizableHandle", "ResizablePanel", "ResizablePanelGroup"],
    options: [
      {
        name: "orientation",
        type: '"horizontal" | "vertical"',
        description: "Layout direction.",
      },
      {
        name: "defaultSize",
        type: "number",
        description: "A panel's starting size, in percent.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "scroll-area",
    name: "Scroll area",
    kind: "component",
    category: "layout",
    summary: "A scrolling region with styled scrollbars.",
    exports: ["ScrollArea", "ScrollBar"],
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
    slug: "separator",
    name: "Separator",
    kind: "component",
    category: "layout",
    summary: "Divides content.",
    exports: ["Separator"],
    options: [
      {
        name: "orientation",
        type: '"horizontal" | "vertical"',
        description: "Direction.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "item",
    name: "Item",
    kind: "component",
    category: "layout",
    summary: "A row with media, content and actions.",
    exports: [
      "Item",
      "ItemMedia",
      "ItemContent",
      "ItemActions",
      "ItemGroup",
      "ItemSeparator",
      "ItemTitle",
      "ItemDescription",
      "ItemHeader",
      "ItemFooter",
    ],
    options: [
      {
        name: "variant",
        type: '"default" | "outline" | "muted"',
        description: "Visual style.",
      },
      {
        name: "size",
        type: '"default" | "sm" | "xs"',
        description: "Density.",
      },
    ],
    variants: ["default", "outline", "muted"],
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
        title: "Muted",
        variant: "muted",
      },
    ],
  },
  {
    slug: "direction",
    name: "Direction",
    kind: "component",
    category: "layout",
    summary: "Sets reading direction for components inside it.",
    exports: ["DirectionProvider", "useDirection"],
    options: [
      {
        name: "dir",
        type: '"ltr" | "rtl"',
        description: "Reading direction.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
