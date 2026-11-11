/**
 * The console's second-tab guard (feature 007, research R5), shared by feature 004's routes and authorizeRequest(),
 * in a module of its own so neither imports the other.
 */
import "server-only";

import type { RequestIdentity } from "../auth/identity";

/** The header platform screens send inside the console shell: the org the page was rendered for (feature 007, R5). */
export const ORG_HEADER = "x-core-platform-org";

/**
 * Refuses a session request made from a page rendered for another org than the session's current one, such as a tab
 * left open after switching org in another tab, so it can't act on the wrong org (feature 007, research R5). Requests
 * without the header, from products and the test app, are unchanged.
 */
export function orgChanged(identity: RequestIdentity, request: Request): Response | null {
  const expected = request.headers.get(ORG_HEADER);
  if (!expected || identity.via !== "session" || expected === identity.orgId) return null;
  return Response.json(
    {
      error: "org_changed",
      code: "org-changed",
      message: "This page is for another organization. Reload to continue.",
    },
    { status: 409, headers: { "cache-control": "no-store" } },
  );
}
