import { notFound } from "next/navigation";

import { AccessProvider, Gate } from "@avrik-ai/core-platform/platform";
import { getAccess } from "@avrik-ai/core-platform/server";

import { ConsoleHeader } from "../../../../../components/console-header";
import { DeleteProjectButton } from "../../../../../components/delete-project-button";
import { authz } from "../../../../../lib/authz";
import { findProject, projectRef } from "../../../../../lib/demo-data";

export const dynamic = "force-dynamic";

/** A detail page: the read is checked on the server, and the Delete button follows the capability map (FR-016). */
export default async function ProjectPage({ params }: { params: Promise<{ app: string; id: string }> }) {
  const { app, id } = await params;
  const access = await getAccess(authz, { appId: app });
  const project = findProject(id);
  if (!project) notFound();
  await access.authorize("demo:project:read", projectRef(project));
  const capabilities = await access.capabilities(["demo:project:update", "demo:project:delete"], projectRef(project));
  return (
    <>
      <ConsoleHeader canCreateOrgs={process.env.ALLOW_ORG_CREATION === "1"} />
      <main className="mx-auto flex max-w-xl flex-col gap-4 p-10">
        <h1 className="text-2xl font-medium" data-testid="project-name">
          {project.name}
        </h1>
        <p data-testid="environment">{project.environment}</p>
        <AccessProvider capabilities={capabilities}>
          <Gate action="demo:project:delete" reason="You can't delete this project.">
            <DeleteProjectButton id={project.id} appId={app} />
          </Gate>
        </AccessProvider>
      </main>
    </>
  );
}
