import { cloudSimulator } from "../../../../lib/directory";

/**
 * Changes how a simulated role answers, for the end-to-end tests (006 task T015). Only in this test app, and only when
 * the simulated provider is allowed.
 */
export async function POST(request: Request) {
  if (process.env.CORE_PLATFORM_ALLOW_SIMULATED_CLOUD !== "1") return new Response(null, { status: 404 });
  const body = (await request.json()) as { roleArn?: string; behavior?: Parameters<typeof cloudSimulator.setRole>[1] };
  if (!body.roleArn || !body.behavior) return Response.json({ error: "invalid" }, { status: 422 });
  cloudSimulator.setRole(body.roleArn, body.behavior);
  return new Response(null, { status: 204 });
}
