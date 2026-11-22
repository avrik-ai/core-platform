/**
 * An agent using the typed client from the published package (feature 008, task T049, FR-026). The consumer test
 * type-checks it under strict settings, so the client's types must be complete and accurate as a product sees them.
 */
import {
  type AuditRecordSummary,
  createCorePlatformClient,
  type ErrorBody,
  exchangeToken,
  type ServiceAccountSummary,
} from "@avrik-ai/core-platform/api";

export async function deniedToday(baseUrl: string, key: string): Promise<AuditRecordSummary[]> {
  const cp = createCorePlatformClient({ baseUrl, token: key });
  const apps = await cp.GET("/apps", { params: { query: { limit: 50 } } });
  if (apps.error) throw new Error(describe(apps.error));
  const firstApp: string | undefined = apps.data.items[0]?.id;

  const records = await cp.GET("/audit", {
    params: { query: { decision: "deny", from: new Date(Date.now() - 86_400_000).toISOString() } },
  });
  if (records.error) throw new Error(describe(records.error));
  const next: string | null = records.data.next;
  void next;

  const accounts = await cp.GET("/service-accounts");
  const names: string[] = accounts.data ? accounts.data.items.map((item: ServiceAccountSummary) => item.name) : [];
  void names;

  if (firstApp) await exchangeToken({ baseUrl, token: key, appId: firstApp });
  return records.data.items;
}

function describe(error: ErrorBody): string {
  return `${error.error}: ${error.message}`;
}
