import type { CSSProperties, ReactNode } from "react";

import { cookies } from "next/headers";

import { Separator, SidebarInset, SidebarProvider, SidebarTrigger } from "@avrik-ai/core-platform/ui";
import { cn } from "cn";

import { isPlaygroundBrandId } from "../_brands/index";
import { ContrastReport } from "../_components/contrast-report";
import { BrandSwitcher } from "../_components/header/brand-switcher";
import { ModeToggle } from "../_components/header/mode-toggle";
import { SearchDialog } from "../_components/header/search-dialog";
import { AppSidebar } from "../_components/sidebar/app-sidebar";

/** Ported from the upstream template's dashboard layout: sidebar plus a sticky 48 px header. */
export default async function ShellLayout({ children }: Readonly<{ children: ReactNode }>) {
  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";
  const savedBrand = cookieStore.get("playground_brand")?.value;
  const brandId = isPlaygroundBrandId(savedBrand) ? savedBrand : undefined;

  return (
    <SidebarProvider
      defaultOpen={defaultOpen}
      style={
        {
          "--sidebar-width": "calc(var(--spacing) * 68)",
        } as CSSProperties
      }
    >
      <AppSidebar variant="sidebar" collapsible="icon" />
      <SidebarInset
        className={cn(
          "[html[data-content-layout=centered]_&>*]:mx-auto",
          "[html[data-content-layout=centered]_&>*]:w-full",
          "[html[data-content-layout=centered]_&>*]:max-w-screen-2xl",
          "peer-data-[variant=inset]:border",
          "[--dashboard-header-height:--spacing(12)]",
          "min-w-0 overflow-x-clip",
        )}
      >
        <header
          className={cn(
            "flex h-12 shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12",
            "[html[data-navbar-style=sticky]_&]:bg-background/50 [html[data-navbar-style=sticky]_&]:sticky [html[data-navbar-style=sticky]_&]:top-0 [html[data-navbar-style=sticky]_&]:z-50 [html[data-navbar-style=sticky]_&]:overflow-hidden [html[data-navbar-style=sticky]_&]:rounded-t-[inherit] [html[data-navbar-style=sticky]_&]:backdrop-blur-md",
          )}
        >
          <div className="flex w-full items-center justify-between px-4 lg:px-6">
            <div className="flex items-center gap-1 lg:gap-2">
              <SidebarTrigger className="-ml-1" />
              <Separator
                orientation="vertical"
                className="mx-2 data-[orientation=vertical]:h-4 data-[orientation=vertical]:self-center"
              />
              <SearchDialog />
            </div>
            <div className="flex items-center gap-2">
              <BrandSwitcher brandId={brandId} />
              <ModeToggle />
            </div>
          </div>
        </header>
        <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden p-4 md:p-6">
          <ContrastReport brandId={brandId} />
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
