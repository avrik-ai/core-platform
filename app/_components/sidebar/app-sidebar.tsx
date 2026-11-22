"use client";

import type { ComponentProps } from "react";

import Link from "next/link";

import {
  BrandLogo,
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@avrik-ai/core-platform/ui";

import { navGroups } from "../../_data/nav";
import { NavMain } from "./nav-main";

export function AppSidebar(props: ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild>
              <Link prefetch={false} href="/">
                <BrandLogo className="h-6 w-auto max-w-full" />
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={navGroups} />
      </SidebarContent>
    </Sidebar>
  );
}
