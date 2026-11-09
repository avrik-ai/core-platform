import type { CatalogEntry } from "../types.ts";

export const overlaysEntries: CatalogEntry[] = [
  {
    slug: "alert-dialog",
    name: "Alert dialog",
    kind: "component",
    category: "overlays",
    summary: "Interrupts to confirm a consequential action.",
    exports: [
      "AlertDialog",
      "AlertDialogAction",
      "AlertDialogCancel",
      "AlertDialogContent",
      "AlertDialogDescription",
      "AlertDialogFooter",
      "AlertDialogHeader",
      "AlertDialogMedia",
      "AlertDialogOverlay",
      "AlertDialogPortal",
      "AlertDialogTitle",
      "AlertDialogTrigger",
    ],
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
    slug: "dialog",
    name: "Dialog",
    kind: "component",
    category: "overlays",
    summary: "A modal window for a focused task.",
    exports: [
      "Dialog",
      "DialogClose",
      "DialogContent",
      "DialogDescription",
      "DialogFooter",
      "DialogHeader",
      "DialogOverlay",
      "DialogPortal",
      "DialogTitle",
      "DialogTrigger",
    ],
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
    slug: "drawer",
    name: "Drawer",
    kind: "component",
    category: "overlays",
    summary: "A panel that slides in, suited to small screens.",
    exports: [
      "Drawer",
      "DrawerPortal",
      "DrawerOverlay",
      "DrawerTrigger",
      "DrawerClose",
      "DrawerContent",
      "DrawerHeader",
      "DrawerFooter",
      "DrawerTitle",
      "DrawerDescription",
    ],
    options: [
      {
        name: "direction",
        type: '"top" | "bottom" | "left" | "right"',
        description: "The edge it opens from.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "sheet",
    name: "Sheet",
    kind: "component",
    category: "overlays",
    summary: "A side panel for details or forms.",
    exports: [
      "Sheet",
      "SheetTrigger",
      "SheetClose",
      "SheetContent",
      "SheetHeader",
      "SheetFooter",
      "SheetTitle",
      "SheetDescription",
    ],
    options: [
      {
        name: "side",
        type: '"top" | "right" | "bottom" | "left"',
        description: "The edge it opens from, set on SheetContent.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "popover",
    name: "Popover",
    kind: "component",
    category: "overlays",
    summary: "Floating content opened by a trigger.",
    exports: [
      "Popover",
      "PopoverAnchor",
      "PopoverContent",
      "PopoverDescription",
      "PopoverHeader",
      "PopoverTitle",
      "PopoverTrigger",
    ],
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
    slug: "hover-card",
    name: "Hover card",
    kind: "component",
    category: "overlays",
    summary: "A preview shown on hover or focus.",
    exports: ["HoverCard", "HoverCardTrigger", "HoverCardContent"],
    options: [
      {
        name: "openDelay",
        type: "number",
        description: "Delay before opening, in milliseconds.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "tooltip",
    name: "Tooltip",
    kind: "component",
    category: "overlays",
    summary: "A short label on hover or focus. Requires TooltipProvider at the root.",
    exports: ["Tooltip", "TooltipContent", "TooltipProvider", "TooltipTrigger"],
    options: [
      {
        name: "delayDuration",
        type: "number",
        description: "Delay before opening, in milliseconds.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "dropdown-menu",
    name: "Dropdown menu",
    kind: "component",
    category: "overlays",
    summary: "A list of actions opened by a trigger.",
    exports: [
      "DropdownMenu",
      "DropdownMenuPortal",
      "DropdownMenuTrigger",
      "DropdownMenuContent",
      "DropdownMenuGroup",
      "DropdownMenuLabel",
      "DropdownMenuItem",
      "DropdownMenuCheckboxItem",
      "DropdownMenuRadioGroup",
      "DropdownMenuRadioItem",
      "DropdownMenuSeparator",
      "DropdownMenuShortcut",
      "DropdownMenuSub",
      "DropdownMenuSubTrigger",
      "DropdownMenuSubContent",
    ],
    options: [
      {
        name: "variant",
        type: '"default" | "destructive"',
        description: "Item style, set on DropdownMenuItem.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "context-menu",
    name: "Context menu",
    kind: "component",
    category: "overlays",
    summary: "A list of actions opened by right-clicking.",
    exports: [
      "ContextMenu",
      "ContextMenuTrigger",
      "ContextMenuContent",
      "ContextMenuItem",
      "ContextMenuCheckboxItem",
      "ContextMenuRadioItem",
      "ContextMenuLabel",
      "ContextMenuSeparator",
      "ContextMenuShortcut",
      "ContextMenuGroup",
      "ContextMenuPortal",
      "ContextMenuSub",
      "ContextMenuSubContent",
      "ContextMenuSubTrigger",
      "ContextMenuRadioGroup",
    ],
    options: [
      {
        name: "variant",
        type: '"default" | "destructive"',
        description: "Item style, set on ContextMenuItem.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
