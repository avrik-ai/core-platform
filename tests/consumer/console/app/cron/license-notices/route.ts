/** The daily license notice run (feature 009, docs/licensing.md), called by the product's scheduler. */
import { cp } from "../../../console";

export async function POST(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response(null, { status: 401 });
  }
  return Response.json(await cp.licensing.sendNotices());
}
