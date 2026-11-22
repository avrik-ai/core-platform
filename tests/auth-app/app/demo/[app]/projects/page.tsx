import Link from "next/link";

import { getAccess, paginateAuthorized } from "@avrik-ai/core-platform/server";

import { ConsoleHeader } from "../../../../components/console-header";
import { authz } from "../../../../lib/authz";
import { projectRef, projectsIn } from "../../../../lib/demo-data";

export const dynamic = "force-dynamic";

/** A list page: scoped to the App, then batch-checked, showing only allowed projects (FR-015). */
export default async function ProjectsPage({
  params,
  searchParams,
}: {
  params: Promise<{ app: string }>;
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { app } = await params;
  const { cursor } = await searchParams;
  const access = await getAccess(authz, { appId: app });
  const all = projectsIn(app);
  const page = await paginateAuthorized({
    access,
    action: "demo:project:read",
    pageSize: 20,
    cursor: cursor ?? null,
    toResource: projectRef,
    fetch: async (from, limit) => {
      const start = from ? Number(from) : 0;
      return {
        items: all.slice(start, start + limit),
        next: start + limit < all.length ? String(start + limit) : null,
      };
    },
  });
  return (
    <>
      <ConsoleHeader canCreateOrgs={process.env.ALLOW_ORG_CREATION === "1"} />
      <main className="mx-auto flex max-w-xl flex-col gap-4 p-10">
        <h1 className="text-2xl font-medium">Projects</h1>
        {page.items.length === 0 ? (
          <p data-testid="empty">No projects you can see.</p>
        ) : (
          <ul data-testid="projects" className="flex flex-col gap-1">
            {page.items.map((project) => (
              <li key={project.id}>
                <Link href={`/demo/${app}/projects/${project.id}`}>{project.name}</Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
