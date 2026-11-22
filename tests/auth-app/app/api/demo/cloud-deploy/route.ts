import { cloudAccess, getAccess } from "@avrik-ai/core-platform/server";

import { authz } from "../../../../lib/authz";

/**
 * How a module's server code uses a cloud account (006 US3): it asks the platform for temporary access for one of its
 * actions in the current App. This demo returns only when it expires, never the credentials.
 */
export async function POST(request: Request) {
  const app = new URL(request.url).searchParams.get("app");
  const body = (await request.json().catch(() => ({}))) as { accountId?: string };
  const access = await getAccess(authz, { appId: app });
  try {
    const granted = await cloudAccess(access, {
      accountId: String(body.accountId ?? ""),
      action: "demo:cloudaccount:deploy",
    });
    return Response.json({
      expiresAt: granted.expiresAt,
      regions: granted.regions,
      providerAccountId: granted.providerAccountId,
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "unavailable") return Response.json({ error: "unavailable" }, { status: 503 });
    return Response.json({ error: "not_found" }, { status: 404 });
  }
}
