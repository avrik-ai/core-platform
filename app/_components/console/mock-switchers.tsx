"use client";

import Link from "next/link";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@avrik/core-platform/ui";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";

/**
 * Stand-ins for feature 005's OrgSwitcher and AppSwitcher, which load their lists from the API. These list mock ones
 * and link back to the console page (feature 007, T081).
 */
export function MockSwitcher(props: { kind: "Organization" | "App"; current: string; options: { name: string }[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="max-w-56 justify-between gap-2">
          <span className="truncate">
            <span className="sr-only">{props.kind}: </span>
            {props.current}
          </span>
          <ChevronsUpDownIcon className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>{props.kind === "App" ? "Apps" : "Organizations"}</DropdownMenuLabel>
        <DropdownMenuGroup>
          {props.options.map((option) => (
            <DropdownMenuItem key={option.name} asChild>
              <Link prefetch={false} href="/console">
                <span className="truncate">{option.name}</span>
                {option.name === props.current ? <CheckIcon className="ml-auto" aria-label="Current" /> : null}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
