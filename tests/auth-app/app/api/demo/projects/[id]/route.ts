import { authorizeRequest } from "@avrik-ai/core-platform/server";

import { authz } from "../../../../../lib/authz";
import { deleteProject, findProject, projectRef } from "../../../../../lib/demo-data";

/** A mutation route: authorized on the server whatever the UI showed (FR-013). A denial is the same 404 as a miss. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const app = new URL(request.url).searchParams.get("app");
  const result = await authorizeRequest(
    authz,
    request,
    "demo:project:delete",
    async () => {
      const project = findProject(id);
      return project ? projectRef(project) : null;
    },
    { appId: app },
  );
  if (result instanceof Response) return result;
  deleteProject(id);
  return new Response(null, { status: 204 });
}
