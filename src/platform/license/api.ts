"use client";

/**
 * License and modules' client (feature 009, contracts/http.md), over the directory screens' client, so it sends
 * `x-core-platform-org` and handles `409 org-changed` like every console screen.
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
    members: () =>
      api<{ items: { kind: string; id: string; name: string | null; email: string; status: string }[] }>(
        "/org/members?status=active",
      ),
  };
}
