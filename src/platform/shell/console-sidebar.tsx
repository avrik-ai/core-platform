"use client";

import type { ReactNode } from "react";

/**
 * The console's sidebar (feature 007, contracts/shell.md, research R11), following the upstream template's
 * `_components/sidebar`: the brand, the org and App switchers, the modules' navigation, the Admin groups, and the
 * template's NavUser footer with the Settings items. Everything it shows was filtered on the server; it receives only
 * labels, addresses and icons rendered as elements (constitution Principle II).
 */
import Link from "next/link";

import { ChevronRightIcon, ChevronsUpDownIcon, LifeBuoyIcon, LogOutIcon } from "lucide-react";

import {
  Avatar,
  AvatarFallback,
  BrandLogo,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
} from "../../ui/index";
import { AppSwitcher } from "../directory/switchers";

export type NavEntry = { label: string; href: string; icon?: ReactNode; current: boolean };

export type ConsoleSidebarProps = {
  brand: { orgLogo?: string | null };
  /** `base`: where the org's addresses start, "" in a single-org installation (feature 013). */
  org: { id: string; slug: string; name: string; base: string };
  /** Feature 013: a single-org installation shows the brand only, never the org. */
  orgMode?: "single" | "multi";
  app: { id: string; slug: string } | null;
  /** One module: its items are shown directly. Several: one group per module (FR-021). */
  modules: { id: string; label: string; icon: ReactNode; accent?: string | undefined; items: NavEntry[] }[];
  /** Already filtered on the server; an empty list hides the Admin menu (FR-020). */
  admin: { group: string; items: NavEntry[] }[];
  settings: NavEntry[];
  user: { name: string; email: string; image: string | null };
  links: { label: string; href: string }[];
  /** Replaces 005's AppSwitcher, which calls the API. The playground passes a mock one. */
  switchers?: { app: ReactNode };
  apiBase?: string;
};

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function NavLinks({ items }: { items: NavEntry[] }) {
  return (
    <SidebarMenu>
      {items.map((item) => (
        <SidebarMenuItem key={item.href}>
          <SidebarMenuButton asChild isActive={item.current} tooltip={item.label}>
            <Link prefetch={false} href={item.href} aria-current={item.current ? "page" : undefined}>
              {item.icon}
              <span className="truncate">{item.label}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

async function signOut() {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: "{}",
  }).catch(() => undefined);
  window.location.assign("/sign-in");
}

export function ConsoleSidebar(props: ConsoleSidebarProps) {
  const orgBase = props.org.base;
  const singleOrg = props.orgMode === "single";
  const single = props.modules.length === 1;
  return (
    <Sidebar collapsible="icon" aria-label="Console">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg">
              {/* The name starts with the brand as shown, so a brand without a logo image still matches its visible
                  text (WCAG 2.5.3); in a multi-org installation the org follows for screen readers, so the org's own
                  logo is decorative. A single-org installation never shows its org (feature 013). */}
              <Link prefetch={false} href={orgBase || "/"}>
                <BrandLogo variant="mark" className="hidden size-6 group-data-[collapsible=icon]:block" />
                <BrandLogo className="h-6 w-auto max-w-full group-data-[collapsible=icon]:hidden" />
                <span className="sr-only">{singleOrg ? " home" : `: ${props.org.name} home`}</span>
                {props.brand.orgLogo && !singleOrg ? (
                  <img
                    src={props.brand.orgLogo}
                    alt=""
                    className="ml-auto h-6 w-auto max-w-16 object-contain group-data-[collapsible=icon]:hidden"
                  />
                ) : null}
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="flex flex-col gap-2 px-1 group-data-[collapsible=icon]:hidden">
          {props.switchers?.app ?? (
            <AppSwitcher
              {...(props.apiBase ? { apiBase: props.apiBase } : {})}
              currentAppId={props.app?.id ?? null}
              hrefFor={(app) => `${orgBase}/${app.slug}`}
              manageHref={`${orgBase}/admin/org/apps`}
            />
          )}
        </div>
      </SidebarHeader>

      <SidebarContent>
        {props.modules.map((module) => (
          <SidebarGroup key={module.id} aria-label={module.label}>
            {single ? null : (
              <SidebarGroupLabel className="gap-2">
                <span
                  className="size-4 shrink-0 [&>svg]:size-4"
                  style={module.accent ? { color: module.accent } : undefined}
                >
                  {module.icon}
                </span>
                <span className="truncate">{module.label}</span>
              </SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <NavLinks items={module.items} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}

        {props.admin.length > 0 ? (
          <SidebarGroup aria-label="Admin">
            <SidebarGroupLabel>Admin</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {props.admin.map((group) => {
                  const open = group.items.some((item) => item.current);
                  return (
                    <Collapsible key={group.group} asChild defaultOpen={open} className="group/collapsible">
                      <SidebarMenuItem>
                        <CollapsibleTrigger asChild>
                          <SidebarMenuButton tooltip={group.group}>
                            <span className="truncate">{group.group}</span>
                            <ChevronRightIcon className="ml-auto transition-transform group-data-[state=open]/collapsible:rotate-90" />
                          </SidebarMenuButton>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <SidebarMenuSub>
                            {group.items.map((item) => (
                              <SidebarMenuSubItem key={item.href}>
                                <SidebarMenuSubButton asChild isActive={item.current}>
                                  <Link
                                    prefetch={false}
                                    href={item.href}
                                    aria-current={item.current ? "page" : undefined}
                                  >
                                    <span className="truncate">{item.label}</span>
                                  </Link>
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            ))}
                          </SidebarMenuSub>
                        </CollapsibleContent>
                      </SidebarMenuItem>
                    </Collapsible>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg">
                  <Avatar className="size-8 rounded-lg" aria-hidden="true">
                    <AvatarFallback className="rounded-lg">{initials(props.user.name)}</AvatarFallback>
                  </Avatar>
                  <span className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{props.user.name}</span>
                    <span className="text-muted-foreground truncate text-xs">{props.user.email}</span>
                  </span>
                  <ChevronsUpDownIcon className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="end" className="min-w-56">
                <DropdownMenuLabel>Settings</DropdownMenuLabel>
                <DropdownMenuGroup>
                  {props.settings.map((item) => (
                    <DropdownMenuItem key={item.href} asChild>
                      <Link prefetch={false} href={item.href}>
                        {item.label}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
                {props.links.length > 0 ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      {props.links.map((link) => (
                        <DropdownMenuItem key={link.href} asChild>
                          <a href={link.href} target="_blank" rel="noreferrer">
                            <LifeBuoyIcon />
                            {link.label}
                          </a>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void signOut()}>
                  <LogOutIcon />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
