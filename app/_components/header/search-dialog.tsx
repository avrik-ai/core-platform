"use client";

import { Fragment, useEffect, useState } from "react";

import { useRouter } from "next/navigation";

import {
  Button,
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@avrik-ai/core-platform/ui";
import { Search } from "lucide-react";

import { navGroups } from "../../_data/nav";
import { platformScreens } from "../../_data/screens";

type SearchItem = { id: string; group: string; label: string; url: string };

const searchItems: SearchItem[] = [
  ...navGroups.flatMap((group) =>
    group.items.flatMap((item) =>
      (item.subItems ?? []).map((sub) => ({ id: sub.id, group: item.title, label: sub.title, url: sub.url })),
    ),
  ),
  ...platformScreens.flatMap((screen) =>
    screen.previewPath
      ? [{ id: `screen-${screen.id}`, group: "Platform screens", label: screen.title, url: screen.previewPath }]
      : [],
  ),
];

const groups = [...new Set(searchItems.map((item) => item.group))];

/** Ported from the upstream template's search dialog, searching catalog entries and reference screens. */
export function SearchDialog() {
  const [open, setOpen] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "j" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        variant="link"
        className="text-muted-foreground px-0! font-normal hover:no-underline"
      >
        <Search data-icon="inline-start" />
        Search
        <kbd className="bg-muted inline-flex h-5 items-center gap-1 rounded border px-1.5 text-[10px] font-medium select-none">
          <span className="text-xs">⌘</span>J
        </kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <Command>
          <CommandInput placeholder="Search components and screens" />
          <CommandList>
            <CommandEmpty>No results found.</CommandEmpty>
            {groups.map((group, index) => (
              <Fragment key={group}>
                {index > 0 && <CommandSeparator />}
                <CommandGroup heading={group}>
                  {searchItems
                    .filter((item) => item.group === group)
                    .map((item) => (
                      <CommandItem
                        key={item.id}
                        value={`${item.group} ${item.label}`}
                        onSelect={() => {
                          setOpen(false);
                          router.push(item.url);
                        }}
                      >
                        {item.label}
                      </CommandItem>
                    ))}
                </CommandGroup>
              </Fragment>
            ))}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
