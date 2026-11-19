"use client";

/**
 * License and modules' client (feature 009, contracts/http.md), over the directory screens' client, so it names the
 * page's org with `x-core-platform-org` like every console screen (feature 013).
 */
import { useDirectoryApi } from "../directory/api";

export type LicenseStageName = "not-licensed" | "active" | "expiring" | "grace" | "read-only" | "locked";

export type LicenseViewData = {
  orgId: string;
  installationId: string;
  canAddKeys: boolean;
  plan: "pro" | "enterprise" | null;
  keys: {
    scope: "org" | "installation";
    licenseId: string;
    customer: string;
    edition: "pro" | "enterprise";
    startsAt: string;
    endsAt: string;
    test: boolean;
    invalid: null | { reason: string };
  }[];
  modules: {
    moduleId: string;
    label: string | null;
    installed: boolean;
    stage: LicenseStageName;
    endsAt: string | null;
    nextStageAt: string | null;
    sources: ("org-key" | "installation-key" | "subscription")[];
    seats: null | {
      limit: number;
      holders: {
        userId: string;
        name: string;
        email: string;
        assignedAt: string;
        overLimit: boolean;
        unused: boolean;
      }[];
      withoutSeat: { userId: string; name: string; email: string }[];
    };
    apps: null | { limit: number; used: number; overLimit: { appId: string; name: string }[] };
  }[];
};

export function useLicenseApi(apiBase?: string) {
  const api = useDirectoryApi(apiBase);
  return {
    view: () => api<LicenseViewData>("/license"),
    add: (key: string) => api<LicenseViewData>("/license", { method: "PUT", json: { key } }),
    remove: () => api<void>("/license", { method: "DELETE" }),
    assignSeat: (moduleId: string, userId: string) =>
      api<void>(`/license/modules/${encodeURIComponent(moduleId)}/seats/${encodeURIComponent(userId)}`, {
        method: "PUT",
      }),
    releaseSeat: (moduleId: string, userId: string) =>
      api<void>(`/license/modules/${encodeURIComponent(moduleId)}/seats/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      }),
    /** Every active member, page by page (at most 100 a page), for the seat picker. */
    members: async () => {
      type Member = { kind: string; id: string; name: string | null; email: string; status: string };
      const items: Member[] = [];
      let cursor: string | null = null;
      // Stops at 10,000 members.
      for (let page = 0; page < 100; page++) {
        const query: string = `/org/members?status=active&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        const body: { items: Member[]; next: string | null } = await api(query);
        items.push(...body.items);
        cursor = body.next;
        if (!cursor) break;
      }
      return { items };
    },
  };
}
