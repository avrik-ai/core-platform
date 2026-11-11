import { CATEGORY_LABELS, catalog } from "../../src/ui/catalog/index";

export type NavSubItem = { id: string; title: string; url: string };

export type NavItem = {
  id: string;
  title: string;
  url?: string;
  subItems?: NavSubItem[];
};

export type NavGroup = { id: string; label?: string; items: NavItem[] };

const categoryItems: NavItem[] = Object.entries(CATEGORY_LABELS).map(([category, title]) => ({
  id: category,
  title,
  subItems: catalog
    .filter((entry) => entry.category === category)
    .map((entry) => ({ id: entry.slug, title: entry.name, url: `/components/${entry.slug}` })),
}));

export const navGroups: NavGroup[] = [
  { id: "components", label: "Components", items: categoryItems },
  {
    id: "platform",
    label: "Platform",
    items: [
      { id: "screens", title: "Platform screens", url: "/screens" },
      { id: "console", title: "Console shell", url: "/console" },
    ],
  },
];
