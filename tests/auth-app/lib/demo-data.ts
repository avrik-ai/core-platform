import "server-only";

import type { ResourceRef } from "@avrik-ai/core-platform/server";

/**
 * The sample module's data (004 task T014): six projects in every App, kept in memory. A real module keeps its data
 * in its own schema. Project ids carry their App, so a project can be found without knowing its App first.
 */
export type Project = { id: string; appId: string; name: string; environment: "sandbox" | "production" };

// Next.js bundles route handlers and pages separately, so module state isn't shared between them; globalThis is.
const store = globalThis as typeof globalThis & { __demoDeleted?: Set<string> };
store.__demoDeleted ??= new Set<string>();
const deleted = store.__demoDeleted;
const NAMES = ["Atlas", "Borealis", "Cirrus", "Delta", "Eclipse", "Fjord"];

export function projectsIn(appId: string): Project[] {
  return NAMES.map((name, index) => ({
    id: `${appId}--p${index + 1}`,
    appId,
    name,
    environment: (index % 2 === 0 ? "sandbox" : "production") as Project["environment"],
  })).filter((project) => !deleted.has(project.id));
}

export function findProject(id: string): Project | null {
  const [appId] = id.split("--");
  return projectsIn(appId ?? "").find((project) => project.id === id) ?? null;
}

export function deleteProject(id: string) {
  deleted.add(id);
}

export function projectRef(project: Project): ResourceRef {
  return {
    type: "demo::Project",
    id: project.id,
    appId: project.appId,
    attributes: { environment: project.environment },
  };
}
