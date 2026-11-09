import type { CatalogEntry } from "../types.ts";

export const navigationEntries: CatalogEntry[] = [
  {
    slug: "breadcrumb",
    name: "Breadcrumb",
    kind: "component",
    category: "navigation",
    summary: "Shows where a page sits in the hierarchy.",
    exports: [
      "Breadcrumb",
      "BreadcrumbList",
      "BreadcrumbItem",
      "BreadcrumbLink",
      "BreadcrumbPage",
      "BreadcrumbSeparator",
      "BreadcrumbEllipsis",
    ],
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
    slug: "menubar",
    name: "Menubar",
    kind: "component",
    category: "navigation",
    summary: "A row of application menus.",
    exports: [
      "Menubar",
      "MenubarPortal",
      "MenubarMenu",
      "MenubarTrigger",
      "MenubarContent",
      "MenubarGroup",
      "MenubarSeparator",
      "MenubarLabel",
      "MenubarItem",
      "MenubarShortcut",
      "MenubarCheckboxItem",
      "MenubarRadioGroup",
      "MenubarRadioItem",
      "MenubarSub",
      "MenubarSubTrigger",
      "MenubarSubContent",
    ],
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
    slug: "navigation-menu",
    name: "Navigation menu",
    kind: "component",
    category: "navigation",
    summary: "Site links with optional panels.",
    exports: [
      "NavigationMenu",
      "NavigationMenuList",
      "NavigationMenuItem",
      "NavigationMenuContent",
      "NavigationMenuTrigger",
      "NavigationMenuLink",
      "NavigationMenuIndicator",
      "NavigationMenuViewport",
      "navigationMenuTriggerStyle",
    ],
    options: [
      {
        name: "viewport",
        type: "boolean",
        description: "Show panels in a shared viewport.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "pagination",
    name: "Pagination",
    kind: "component",
    category: "navigation",
    summary: "Links between pages of results.",
    exports: [
      "Pagination",
      "PaginationContent",
      "PaginationEllipsis",
      "PaginationItem",
      "PaginationLink",
      "PaginationNext",
      "PaginationPrevious",
    ],
    options: [
      {
        name: "isActive",
        type: "boolean",
        description: "Marks the current page, set on PaginationLink.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "sidebar",
    name: "Sidebar",
    kind: "component",
    category: "navigation",
    summary: "The console's collapsible side navigation.",
    exports: [
      "Sidebar",
      "SidebarContent",
      "SidebarFooter",
      "SidebarGroup",
      "SidebarGroupAction",
      "SidebarGroupContent",
      "SidebarGroupLabel",
      "SidebarHeader",
      "SidebarInput",
      "SidebarInset",
      "SidebarMenu",
      "SidebarMenuAction",
      "SidebarMenuBadge",
      "SidebarMenuButton",
      "SidebarMenuItem",
      "SidebarMenuSkeleton",
      "SidebarMenuSub",
      "SidebarMenuSubButton",
      "SidebarMenuSubItem",
      "SidebarProvider",
      "SidebarRail",
      "SidebarSeparator",
      "SidebarTrigger",
      "useSidebar",
    ],
    options: [
      {
        name: "variant",
        type: '"sidebar" | "floating" | "inset"',
        description: "Visual style.",
      },
      {
        name: "collapsible",
        type: '"offcanvas" | "icon" | "none"',
        description: "How it collapses.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "tabs",
    name: "Tabs",
    kind: "component",
    category: "navigation",
    summary: "Switches between related views in place.",
    exports: ["Tabs", "TabsList", "TabsTrigger", "TabsContent", "tabsListVariants"],
    options: [
      {
        name: "value",
        type: "string",
        description: "Controlled tab.",
      },
      {
        name: "variant",
        type: '"default" | "line"',
        description: "Visual style, set on TabsList.",
      },
    ],
    variants: ["default", "line"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Line",
        variant: "line",
      },
    ],
  },
  {
    slug: "command",
    name: "Command",
    kind: "component",
    category: "navigation",
    summary: "A searchable command list.",
    exports: [
      "Command",
      "CommandDialog",
      "CommandInput",
      "CommandList",
      "CommandEmpty",
      "CommandGroup",
      "CommandItem",
      "CommandShortcut",
      "CommandSeparator",
    ],
    options: [
      {
        name: "value",
        type: "string",
        description: "Controlled highlighted item.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
