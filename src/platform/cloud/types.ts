/**
 * What the cloud account screens read from /api/core-platform/v1/cloud (006 contracts/http.md). The server decides
 * every permission; these are the shapes it answers with.
 */

export type CloudScope = { kind: "org" } | { kind: "apps"; apps: { id: string; name: string; removed: boolean }[] };

export type CloudWarning = {
  module: string | null;
  kind: "missing_permission" | "unchecked" | "region_disabled";
  action?: string;
  region?: string;
  message: string;
};

export type CloudCheck = {
  at: string;
  trigger: "connect" | "test" | "scheduled" | "use";
  outcome: "ok" | "ok_with_warnings" | "refused" | "unreachable" | "wrong_account";
  reachedAccountId: string | null;
  reason: string | null;
  warnings: CloudWarning[];
};

export type CloudAccount = {
  id: string;
  name: string;
  provider: "aws" | "azure" | "gcp";
  providerAccountId: string;
  scope: CloudScope;
  status: "connected" | "error" | "disconnected";
  statusReason: string | null;
  failingSince: string | null;
  defaultRegion: string | null;
  allowedRegions: string[];
  lastCheck: CloudCheck | null;
  lastUsedAt: string | null;
  connectedBy: { id: string; name: string } | null;
  connectedAt: string | null;
  simulated: boolean;
  base: string;
};

export type CloudConnection = {
  id: string;
  name: string;
  provider: "aws";
  status: "pending" | "expired" | "completed" | "cancelled";
  expectedAccountId: string | null;
  scope: CloudScope;
  defaultRegion: string | null;
  allowedRegions: string[];
  expiresAt: string;
  lastError: { code: string; message: string; at: string } | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  accountId: string | null;
};

export type TemplateGrant = { module: string | null; label: string; description: string; actions: string[] };

export type CloudConnectionSetup = CloudConnection & {
  externalId: string;
  template: { body: string; fileName: string; sha256: string };
  oneClickUrl: string | null;
  grants: TemplateGrant[];
  instructions: string[];
};

export type CloudAccountDetails = CloudAccount & {
  checks: CloudCheck[];
  connections: CloudConnection[];
  externalId: string | null;
  roleArn: string | null;
  canManage: boolean;
};

export type CloudAccountList = {
  accounts: CloudAccount[];
  pending: CloudConnection[];
  next: string | null;
  canManage: boolean;
};

export type CloudSetup = {
  providers: { id: "aws"; simulated: boolean; oneClick: boolean }[];
  defaultRegion: string | null;
  templateModules: string[];
  modules: {
    id: string;
    label: string;
    entitled: boolean;
    permissions: { label: string; description: string; actions: string[] }[];
  }[];
  template: { body: string; fileName: string; sha256: string } | null;
  grants: TemplateGrant[];
  base: string;
};

export type AppOption = { id: string; name: string };

/** Plain-language labels for check outcomes. */
export const OUTCOME_LABELS: Record<CloudCheck["outcome"], string> = {
  ok: "Reached the account",
  ok_with_warnings: "Reached the account, with warnings",
  refused: "AWS refused access",
  unreachable: "AWS couldn't be reached",
  wrong_account: "Reached a different account",
};

export const TRIGGER_LABELS: Record<CloudCheck["trigger"], string> = {
  connect: "When connected",
  test: "Tested",
  scheduled: "Daily check",
  use: "A product's use",
};

export function formatTime(value: string | null): string {
  if (!value) return "Never";
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function scopeLabel(scope: CloudScope): string {
  if (scope.kind === "org") return "Whole org";
  const live = scope.apps.filter((app) => !app.removed).map((app) => app.name);
  return live.length > 0 ? live.join(", ") : "No Apps (all removed)";
}

/** The causes AWS doesn't tell apart (research R5), for a refusal. */
export const REFUSAL_CHECKLIST = [
  "The role exists in this AWS account, with this exact ARN.",
  "Its trust policy names this console's AWS identity, as the template sets it.",
  "Its trust policy requires this connection's external ID.",
];

export const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;

/** Regions from comma- or space-separated text. */
export const parseRegions = (text: string) =>
  [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ].sort();
