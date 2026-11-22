"use client";

/**
 * The command palette (feature 007, FR-023, research R11), following the upstream template's header SearchDialog. It
 * opens with ⌘J or Ctrl+J, as in the template, ⌘K or Ctrl+K, or the header button. Pages come with the shell, already
 * filtered on the server; Apps load once, on first open, from feature 005's routes, unless `targets` supplies
 * them (the playground). Orgs aren't listed: each is reached by its address (feature 013).
 */
import { useCallback, useEffect, useState } from "react";

import { SearchIcon } from "lucide-react";

import {
  Button,
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Kbd,
} from "../../ui/index";
import { useConsoleContext, useConsoleFetch } from "./console-context";

export type PaletteItem = { group: string; label: string; href: string; keywords?: string[]; detail?: string };

type Targets = { apps: PaletteItem[] };

export function CommandPalette(props: {
  items: PaletteItem[];
  orgSlug: string;
  /** Where the org's addresses start: "/<slug>", or "" in a single-org installation (feature 013). */
  orgBase?: string;
  apiBase?: string;
  targets?: Targets;
}) {
  const context = useConsoleContext();
  const consoleFetch = useConsoleFetch();
  const orgBase = props.orgBase ?? `/${props.orgSlug}`;
  const apiBase = props.apiBase ?? context.apiBase;
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<Targets | null>(props.targets ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.key === "j" || event.key === "k") && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const load = useCallback(async () => {
    if (targets || props.targets) return;
    try {
      // Apps only: there's no org selector, so other orgs are reached by their address (feature 013, FR-012).
      const response = await consoleFetch(`${apiBase}/me/apps`);
      if (!response.ok) throw new Error(String(response.status));
      const apps = ((await response.json()) as { items: { id: string; name: string; slug: string }[] }).items;
      setTargets({
        apps: (apps ?? []).map((app) => ({
          group: "Apps",
          label: app.name,
          href: `${orgBase}/${app.slug}`,
          keywords: [app.slug],
        })),
      });
    } catch {
      setFailed(true);
    }
  }, [apiBase, consoleFetch, orgBase, props.targets, targets]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const go = (item: PaletteItem) => {
    setOpen(false);
    window.location.assign(item.href);
  };
  const groups = new Map<string, PaletteItem[]>();
  for (const item of [...props.items, ...(targets?.apps ?? [])]) {
    groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  }
  // Same-named results show where they are (spec edge case "Duplicate command palette names").
  const counts = new Map<string, number>();
  for (const item of props.items) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);

  // Single root: a Fragment here flattens into ConsoleHeader's action row and trips React's missing-key warning.
  return (
    <div className="contents">
      <Button
        variant="outline"
        size="sm"
        className="text-muted-foreground gap-2 font-normal"
        onClick={() => setOpen(true)}
      >
        <SearchIcon aria-hidden="true" />
        <span>
          <span className="sr-only sm:not-sr-only">Search</span>
          <span className="sr-only"> pages and Apps</span>
        </span>
        <Kbd className="hidden sm:inline-flex" aria-hidden="true">
          ⌘J
        </Kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Find a page or App">
        <Command>
          <CommandInput placeholder="Search pages and Apps…" />
          <CommandList>
            <CommandEmpty>{failed ? "Apps couldn't be loaded." : "Nothing matches."}</CommandEmpty>
            {[...groups.entries()].map(([group, items]) => (
              <CommandGroup key={group} heading={group}>
                {items.map((item) => (
                  <CommandItem
                    key={`${group}:${item.href}`}
                    value={`${item.label} ${item.detail ?? ""} ${(item.keywords ?? []).join(" ")} ${item.href}`}
                    onSelect={() => go(item)}
                  >
                    <span className="truncate">{item.label}</span>
                    {item.detail && (counts.get(item.label) ?? 0) > 1 ? (
                      <span className="text-muted-foreground ml-auto truncate text-xs">{item.detail}</span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </CommandDialog>
    </div>
  );
}
