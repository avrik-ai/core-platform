"use client";

import { useState } from "react";

/**
 * The org and App switchers (005 US3, FR-023 to FR-025): searchable, keyboard-operable dropdowns a console can place
 * on any page, modeled on the template sidebar's team switcher. Feature 007's shell puts them in its sidebar.
 */
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "lucide-react";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../ui/index";
import { webAddress } from "../auth/safe-path";
import { useLoad } from "../authz/api";
import { useDirectoryApi } from "./api";

type MyOrg = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  current: boolean;
  scheduledForDeletion: boolean;
};
type MyApp = { id: string; name: string; slug: string; lastUsed: boolean };

const initial = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

export type OrgSwitcherProps = {
  apiBase?: string;
  /** Where the product mounts auth.handler. Defaults to "/api/auth". */
  authBasePath?: string;
  /** Shown as "Create an org" when the installation allows it. */
  createHref?: string;
  /** Where an Org Owner reviews a scheduled deletion. Defaults to "/orgs/{id}/deletion". */
  deletionHref?: (org: { id: string; slug: string }) => string;
  /** Where to go after switching. Defaults to "/". */
  afterSwitchHref?: string;
};

export function OrgSwitcher(props: OrgSwitcherProps) {
  const api = useDirectoryApi(props.apiBase);
  const orgs = useLoad(() => api<{ items: MyOrg[] }>("/me/orgs").then((body) => body.items), []);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = orgs.data?.find((org) => org.current);

  async function choose(org: MyOrg) {
    setError(null);
    if (org.scheduledForDeletion) {
      window.location.assign(props.deletionHref?.(org) ?? `/orgs/${org.id}/deletion`);
      return;
    }
    const response = await fetch(`${props.authBasePath ?? "/api/auth"}/core-platform/switch-org`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId: org.id }),
    });
    if (response.ok) {
      window.location.assign(props.afterSwitchHref ?? "/");
      return;
    }
    const body = (await response.json().catch(() => ({}))) as { code?: string; ssoUrl?: string };
    const ssoAddress = body.code === "SSO_REQUIRED" ? webAddress(body.ssoUrl) : undefined;
    if (ssoAddress) window.location.assign(ssoAddress);
    else setError("That organization isn't available.");
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="max-w-56 justify-between gap-2">
          <Avatar className="size-5 rounded-sm" aria-hidden="true">
            {current?.logo ? <AvatarImage src={current.logo} alt="" /> : null}
            <AvatarFallback className="rounded-sm text-[10px]">{initial(current?.name ?? "")}</AvatarFallback>
          </Avatar>
          <span className="truncate">
            <span className="sr-only">Organization: </span>
            {current?.name ?? "Choose an organization"}
          </span>
          <ChevronsUpDownIcon className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Find an organization" aria-label="Find an organization" />
          <CommandList>
            <CommandEmpty>{orgs.status === "loading" ? "Loading…" : "No organizations match."}</CommandEmpty>
            <CommandGroup heading="Organizations">
              {(orgs.data ?? []).map((org) => (
                <CommandItem key={org.id} value={`${org.name} ${org.slug}`} onSelect={() => void choose(org)}>
                  <span className="truncate">{org.name}</span>
                  {org.scheduledForDeletion ? (
                    <span className="text-muted-foreground ml-auto text-xs">Scheduled for deletion</span>
                  ) : org.current ? (
                    <CheckIcon className="ml-auto" aria-label="Current" />
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
            {props.createHref ? (
              <CommandGroup className="border-t">
                <CommandItem
                  value="create an organization"
                  onSelect={() => window.location.assign(props.createHref ?? "")}
                >
                  <PlusIcon />
                  Create an organization
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
        {error ? (
          <p className="text-destructive px-3 pb-2 text-xs" role="alert">
            {error}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export type AppSwitcherProps = {
  apiBase?: string;
  currentAppId: string | null;
  /** Where each App's pages are, such as `/insights/${app.slug}`. */
  hrefFor: (app: { id: string; slug: string }) => string;
  /** Shown as "Manage Apps". */
  manageHref?: string;
};

export function AppSwitcher(props: AppSwitcherProps) {
  const api = useDirectoryApi(props.apiBase);
  const apps = useLoad(() => api<{ items: MyApp[] }>("/me/apps").then((body) => body.items), []);
  const [open, setOpen] = useState(false);
  const current = apps.data?.find((app) => app.id === props.currentAppId);

  async function choose(app: MyApp) {
    await api(`/me/apps/${app.id}/used`, { method: "POST", json: {} }).catch(() => undefined);
    window.location.assign(props.hrefFor(app));
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="max-w-56 justify-between gap-2">
          <span className="truncate">
            <span className="sr-only">App: </span>
            {current?.name ?? "Choose an App"}
          </span>
          <ChevronsUpDownIcon className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Find an App" aria-label="Find an App" />
          <CommandList>
            <CommandEmpty>
              {apps.status === "loading"
                ? "Loading…"
                : apps.data?.length
                  ? "No Apps match."
                  : "You're not in any App yet."}
            </CommandEmpty>
            <CommandGroup heading="Apps">
              {(apps.data ?? []).map((app) => (
                <CommandItem key={app.id} value={`${app.name} ${app.slug}`} onSelect={() => void choose(app)}>
                  <span className="truncate">{app.name}</span>
                  {app.id === props.currentAppId ? <CheckIcon className="ml-auto" aria-label="Current" /> : null}
                </CommandItem>
              ))}
            </CommandGroup>
            {props.manageHref ? (
              <CommandGroup className="border-t">
                <CommandItem value="manage apps" onSelect={() => window.location.assign(props.manageHref ?? "")}>
                  Manage Apps
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
