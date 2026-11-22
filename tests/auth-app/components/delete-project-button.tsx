"use client";

import { useState } from "react";

import { Button } from "@avrik-ai/core-platform/ui";

/** Calls the sample module's delete route, which checks demo:project:delete again on the server. */
export function DeleteProjectButton({ id, appId, disabled }: { id: string; appId: string; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "deleted" | "refused">("idle");
  async function remove() {
    const response = await fetch(`/api/demo/projects/${encodeURIComponent(id)}?app=${encodeURIComponent(appId)}`, {
      method: "DELETE",
    });
    setState(response.ok ? "deleted" : "refused");
  }
  return (
    <div className="flex items-center gap-3">
      <Button variant="destructive" onClick={remove} disabled={disabled === true || state === "deleted"}>
        Delete
      </Button>
      {state === "deleted" ? <span role="status">Deleted</span> : null}
      {state === "refused" ? <span role="status">Not found</span> : null}
    </div>
  );
}
