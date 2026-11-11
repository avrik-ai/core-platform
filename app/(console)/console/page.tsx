import { Suspense } from "react";

import { cookies } from "next/headers";

import {
  AccessProvider,
  Breadcrumbs,
  CommandPalette,
  ConsoleContextProvider,
  ConsoleHeader,
  ConsoleSidebar,
  HomeTabs,
  ThemeToggle,
} from "@avrik/core-platform/platform";
import { SidebarInset, SidebarProvider } from "@avrik/core-platform/ui";
import { NotebookPenIcon } from "lucide-react";
import type { Metadata } from "next";

import { NotebooksList } from "../../../examples/modules/notes/views/notebooks-list";
import { NotesDashboard } from "../../../examples/modules/notes/views/notes-dashboard";
import { NotesTable } from "../../../examples/modules/notes/views/notes-table";
import { isPlaygroundBrandId } from "../../_brands/index";
import { MockNotesSettingsTab } from "../../_components/console/mock-settings-tab";
import { MockSwitcher } from "../../_components/console/mock-switchers";
import { BrandSwitcher } from "../../_components/header/brand-switcher";
import { PreviewMarker } from "../../_components/preview-marker";
import {
  adminGroups,
  CONSOLE_VIEWS,
  type ConsoleView,
  consoleApps,
  consoleOrg,
  consoleOrgs,
  consoleUser,
  crumbs,
  homeTabs,
  notebooks,
  noteSeries,
  notes,
  notesNav,
  paletteItems,
  paletteTargets,
  settingsNav,
} from "../../_data/console";

export const metadata: Metadata = { title: "Console shell · core-platform playground" };

/**
 * The console shell with the Notes module's views (feature 007, T081, research R17), with mock props only. The shell's
 * parts take their data as props, and the parts that would call the API get mock stand-ins: `switchers` for the org
 * and App switchers, `targets` for the palette, `save={false}` for the theme toggle, and the App already recorded as
 * the one last used. So the page makes no request to `/api/` (tests/e2e/no-external-requests.spec.ts).
 */
export default async function ConsolePage(props: { searchParams: Promise<{ view?: string }> }) {
  const requested = (await props.searchParams).view;
  const view: ConsoleView = CONSOLE_VIEWS.includes(requested as ConsoleView) ? (requested as ConsoleView) : "notes";
  const cookieStore = await cookies();
  const open = cookieStore.get("sidebar_state")?.value !== "false";
  const savedBrand = cookieStore.get("playground_brand")?.value;
  const brandId = isPlaygroundBrandId(savedBrand) ? savedBrand : undefined;
  const app = consoleApps[0] as (typeof consoleApps)[number];

  return (
    <ConsoleContextProvider orgId={consoleOrg.id} orgName={consoleOrg.name} appId={app.id} lastAppId={app.id}>
      <AccessProvider capabilities={{ at: "", allowed: {} }} modules={{ notes: { state: "on", label: "Notes" } }}>
        <SidebarProvider defaultOpen={open} style={{ "--sidebar-width": "calc(var(--spacing) * 68)" } as never}>
          <ConsoleSidebar
            brand={{}}
            org={consoleOrg}
            app={app}
            modules={[
              {
                id: "notes",
                label: "Notes",
                icon: <NotebookPenIcon className="size-4" />,
                items: notesNav(view),
              },
            ]}
            admin={adminGroups}
            settings={settingsNav(view)}
            user={consoleUser}
            links={[{ label: "Documentation", href: "/screens" }]}
            canCreateOrgs={false}
            switchers={{
              org: <MockSwitcher kind="Organization" current={consoleOrg.name} options={consoleOrgs} />,
              app: <MockSwitcher kind="App" current={app.name} options={consoleApps} />,
            }}
          />
          <SidebarInset className="min-w-0 overflow-x-clip">
            <ConsoleHeader
              breadcrumbs={<Breadcrumbs items={crumbs(view)} />}
              palette={<CommandPalette items={paletteItems} orgSlug={consoleOrg.slug} targets={paletteTargets} />}
              actions={
                <>
                  <BrandSwitcher brandId={brandId} />
                  <ThemeToggle save={false} />
                </>
              }
            />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 p-4 md:p-6" data-testid="console-content">
              <Suspense>
                <PreviewMarker />
              </Suspense>
              {view === "settings" ? (
                <section className="flex max-w-xl flex-col gap-4" aria-labelledby="console-settings-title">
                  <h1 id="console-settings-title" className="text-xl font-semibold">
                    App settings: Notes
                  </h1>
                  <MockNotesSettingsTab />
                </section>
              ) : (
                <>
                  <HomeTabs appId={app.id} tabs={homeTabs} />
                  <h1 className="sr-only">Notes</h1>
                  <NotesDashboard total={notes.length} series={noteSeries} />
                  <NotesTable notes={notes} base="/console" canCreate />
                  <div id="notebooks">
                    <NotebooksList notebooks={notebooks} />
                  </div>
                </>
              )}
            </div>
          </SidebarInset>
        </SidebarProvider>
      </AccessProvider>
    </ConsoleContextProvider>
  );
}
