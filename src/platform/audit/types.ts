/**
 * What the audit log screen reads from /audit (008 contracts/http.md), its filters as they're written to the address,
 * and labels. The shapes match AuditRecordSummary and AuditRecordDetail in src/server/audit/records.ts.
 */

export type AuditKind = "authorization" | "admin_change" | "authentication" | "module_event";
export type ActorType = "user" | "service_account" | "system";

export type AuditRecord = {
  id: string;
  at: string;
  kind: AuditKind;
  /** Feature 011: the module that recorded a module event; null for every other kind. */
  module: { id: string; label: string } | null;
  actor: { type: ActorType; id: string | null; label: string | null };
  action: string;
  actionLabel: string | null;
  resource: { type: string | null; id: string | null; label: string | null };
  app: { id: string; name: string | null } | null;
  decision: "allow" | "deny" | null;
  source: string;
  itemCount: number;
};

export type AuditRecordDetail = AuditRecord & {
  reasons: { role: string | null; permissionSet: string | null; rule: string | null; effect: "allow" | "deny" }[];
  items: { action: string; resourceType: string; resourceId: string; allowed: boolean; rules: string[] }[];
  details: Record<string, unknown>;
};

export type AuditPage = { items: AuditRecord[]; next: string | null; scope: "org" | { apps: string[] } };

/**
 * The view, as the address holds it. Dates are days in the viewer's timezone, `to` inclusive; with neither, the last 7
 * days. `record` is the open record.
 */
export type AuditView = {
  from: string;
  to: string;
  kind: string;
  /** Feature 011: a module id, for module events. */
  module: string;
  decision: string;
  app: string;
  actorType: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  record: string;
};

export const VIEW_KEYS = [
  "from",
  "to",
  "kind",
  "module",
  "decision",
  "app",
  "actorType",
  "actorId",
  "action",
  "resourceType",
  "resourceId",
  "record",
] as const satisfies readonly (keyof AuditView)[];

export const EMPTY_VIEW: AuditView = Object.fromEntries(VIEW_KEYS.map((key) => [key, ""])) as AuditView;

export function viewFromSearch(search: string): AuditView {
  const params = new URLSearchParams(search);
  const view = { ...EMPTY_VIEW };
  for (const key of VIEW_KEYS) view[key] = params.get(key)?.slice(0, 200) ?? "";
  if (!DAY.test(view.from)) view.from = "";
  if (!DAY.test(view.to)) view.to = "";
  return view;
}

/** The address's query for a view, keeping parameters the screen doesn't own. */
export function searchOfView(view: AuditView, current: string): string {
  const params = new URLSearchParams(current);
  for (const key of VIEW_KEYS) {
    if (view[key]) params.set(key, view[key]);
    else params.delete(key);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_DAYS = 7;

/** A local day as YYYY-MM-DD. */
export function dayOf(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of a YYYY-MM-DD day. */
export function dateOfDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, date);
}

export const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/** The days a view shows: its own, or the last 7 days. */
export function rangeOfView(view: AuditView): { from: Date; to: Date } {
  const today = dateOfDay(dayOf(new Date()));
  const to = view.to ? dateOfDay(view.to) : view.from ? dateOfDay(view.from) : today;
  const from = view.from ? dateOfDay(view.from) : addDays(to, -(DEFAULT_DAYS - 1));
  return { from, to };
}

/** The API's filters for a view: `from` and the exclusive `to` as ISO datetimes (contracts/http.md). */
export function apiFilters(view: AuditView): Record<string, string | undefined> {
  const dates =
    view.from || view.to
      ? {
          from: rangeOfView(view).from.toISOString(),
          to: addDays(rangeOfView(view).to, 1).toISOString(),
        }
      : {};
  return {
    ...dates,
    kind: view.kind || undefined,
    module: view.module || undefined,
    decision: view.decision || undefined,
    app: view.app || undefined,
    actorType: view.actorType || undefined,
    actorId: view.actorType && view.actorType !== "system" ? view.actorId || undefined : undefined,
    action: view.action.trim() || undefined,
    resourceType: view.resourceType.trim() || undefined,
    resourceId: view.resourceId.trim() || undefined,
  };
}

export const KIND_LABELS: Record<AuditKind, string> = {
  authorization: "Decision",
  admin_change: "Admin change",
  authentication: "Sign-in",
  module_event: "Module event",
};

export const ACTOR_LABELS: Record<ActorType, string> = {
  user: "Person",
  service_account: "Service account",
  system: "System",
};

export const actorText = (actor: AuditRecord["actor"]) =>
  actor.type === "system" ? (actor.label ?? "System") : (actor.label ?? actor.id ?? "Unknown");

export const resourceText = (record: AuditRecord) => {
  if (record.itemCount > 0) return `${record.itemCount} ${record.itemCount === 1 ? "item" : "items"}`;
  if (!record.resource.type) return "None";
  return record.resource.label ?? record.resource.id ?? record.resource.type;
};

export const formatLocal = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

export const formatUtc = (value: string) => `${new Date(value).toISOString().replace("T", " ").slice(0, 19)} UTC`;
