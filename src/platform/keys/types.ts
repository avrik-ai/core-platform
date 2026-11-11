/**
 * What the service account screens read from /service-accounts (008 contracts/http.md), and their labels. The shapes
 * match ServiceAccountSummary and KeySummary in src/server/keys/common.ts; `./platform` never imports the server.
 */

export type ServiceAccount = {
  id: string;
  name: string;
  description: string | null;
  appId: string | null;
  appName: string | null;
  status: "active" | "disabled";
  roles: { roleName: string; appName: string | null }[];
  usableKeys: number;
  lastUsedAt: string | null;
  createdAt: string;
  base: string;
};

export type ServiceAccountList = { items: ServiceAccount[]; next: string | null; canManageOrg: boolean };

export type KeyStatus = "active" | "expiring" | "overlap" | "expired" | "revoked" | "unusable";

export type ServiceAccountKey = {
  id: string;
  name: string;
  prefix: string;
  appId: string | null;
  appName: string | null;
  status: KeyStatus;
  createdAt: string;
  createdBy: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  overlapEndsAt: string | null;
  refusedLast24h: number;
  lastRefusedHour: string | null;
};

export type ServiceAccountAssignment = {
  id: string;
  roleId: string;
  roleName: string;
  appId: string | null;
  appName: string | null;
};

export type ServiceAccountDetails = ServiceAccount & {
  keys: ServiceAccountKey[];
  assignments: ServiceAccountAssignment[];
  canManage: boolean;
};

export type CreatedKey = { key: string; summary: ServiceAccountKey };

export type AppOption = { id: string; name: string };

/** Key lifetimes in days (SERVICE_ACCOUNT_KEY_DAYS), with 90 the default (FR-004). */
export const KEY_LIFETIMES = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 180, label: "180 days" },
  { days: 365, label: "1 year" },
] as const;
export const DEFAULT_KEY_DAYS = 90;

/** How long a rotated key keeps working (KEY_OVERLAPS), with a day the default (FR-007). */
export const KEY_OVERLAPS = [
  { value: "none", label: "None", detail: "The old key stops working now." },
  { value: "1h", label: "1 hour", detail: "Both keys work for an hour." },
  { value: "1d", label: "1 day", detail: "Both keys work for a day." },
  { value: "7d", label: "7 days", detail: "Both keys work for a week." },
] as const;
export type KeyOverlap = (typeof KEY_OVERLAPS)[number]["value"];
export const DEFAULT_OVERLAP: KeyOverlap = "1d";

export const belongsTo = (account: { appId: string | null; appName: string | null }) =>
  account.appId ? `App ${account.appName ?? ""}`.trim() : "Whole org";

export function formatTime(value: string | null | undefined, empty = "Never"): string {
  if (!value) return empty;
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDay(value: string | null | undefined, empty = "Never"): string {
  if (!value) return empty;
  return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** A key can be rotated or revoked until it's revoked or has expired. */
export const isLive = (key: ServiceAccountKey) => key.status !== "revoked" && key.status !== "expired";
