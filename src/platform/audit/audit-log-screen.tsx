"use client";

import { type ReactNode, useEffect, useState } from "react";

/**
 * Admin › Security › Audit log (008 US2; FR-014 to FR-019, FR-039): the org's authorization decisions, admin changes
 * and sign-ins, filtered with every filter in the address, a record sheet and the CSV export. Modeled on the
 * template's users table with a details sheet (research R20). App-level readers see only their Apps' records, checked
 * on the server.
 */
import { DownloadIcon, FilterXIcon } from "lucide-react";

import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  DateRangeFilter,
  Field,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "../../ui/index";
import { type Definition, type Directory, useLoad } from "../authz/api";
import { DirectoryError, query, useDirectoryApi } from "../directory/api";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import { useConsoleContext } from "../shell/console-context";
import { DecisionBadge, RecordSheet } from "./record-sheet";
import {
  ACTOR_LABELS,
  type AuditPage,
  type AuditRecord,
  type AuditView,
  actorText,
  addDays,
  apiFilters,
  DEFAULT_DAYS,
  dayOf,
  EMPTY_VIEW,
  formatLocal,
  formatUtc,
  KIND_LABELS,
  rangeOfView,
  resourceText,
  searchOfView,
  viewFromSearch,
} from "./types";

export type AuditLogScreenProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
};

type AppOption = { id: string; name: string };
type Loaded = { page: AuditPage } | { notFound: true };

/** The date range presets, from today. */
const presets = () => {
  const today = new Date();
  return [7, 30, 90].map((days) => ({
    label: `Last ${days} days`,
    range: { from: addDays(today, -(days - 1)), to: today },
  }));
};

/** A text filter, applied when the person presses Enter or leaves the field, not on every keystroke. */
function TextFilter(props: {
  id: string;
  value: string;
  onApply: (value: string) => void;
  placeholder: string;
  list?: string;
  disabled?: boolean;
  className: string;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const apply = () => {
    if (text.trim() !== props.value) props.onApply(text.trim());
  };
  return (
    <Input
      id={props.id}
      className={props.className}
      list={props.list}
      placeholder={props.placeholder}
      disabled={props.disabled}
      value={text}
      maxLength={200}
      onChange={(event) => setText(event.target.value)}
      onBlur={apply}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          apply();
        }
      }}
    />
  );
}

/** A filter-bar field with a visible label. */
function Labelled(props: { id: string; label: string; children: ReactNode }) {
  return (
    <Field className="w-auto gap-1">
      <FieldLabel htmlFor={props.id} className="text-xs">
        {props.label}
      </FieldLabel>
      {props.children}
    </Field>
  );
}

export function AuditLogScreen(props: AuditLogScreenProps = {}) {
  const base = props.apiBase ?? "/api/core-platform/v1";
  const api = useDirectoryApi(props.apiBase);
  const { orgId } = useConsoleContext();
  // The view comes from the address once the page is in the browser, so a copied link reproduces it.
  const [view, setView] = useState<AuditView | null>(null);
  useEffect(() => setView(viewFromSearch(window.location.search)), []);
  useEffect(() => {
    if (!view) return;
    const next = `${window.location.pathname}${searchOfView(view, window.location.search)}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, "", next);
    }
  }, [view]);

  const filters = view ? apiFilters(view) : null;
  const filterKey = JSON.stringify(filters);
  const [extra, setExtra] = useState<AuditRecord[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const list = useLoad(async (): Promise<Loaded | null> => {
    if (!filters) return null;
    try {
      const page = await api<AuditPage>(`/audit${query({ ...filters, limit: 50 })}`);
      setExtra([]);
      setNext(page.next);
      return { page };
    } catch (error) {
      // No audit access here is the same not-found as a missing page (constitution Principle II).
      if (error instanceof DirectoryError && error.body.status === 404) return { notFound: true };
      throw error;
    }
  }, [filterKey]);
  const page = list.data && "page" in list.data ? list.data.page : null;
  const scope = page?.scope;
  const apps = useLoad(
    async (): Promise<AppOption[]> =>
      page
        ? api<{ items: AppOption[] }>("/apps?limit=100")
            .then((body) => body.items.map(({ id, name }) => ({ id, name })))
            .catch(() => [])
        : [],
    [Boolean(page)],
  );
  const definition = useLoad(
    async () => (page ? api<Definition>("/authz/definition").catch(() => null) : null),
    [Boolean(page)],
  );
  // People and service accounts for the actor picker; readers without platform:role:read get "System" only.
  const directory = useLoad(
    async () => (page ? api<Directory>("/authz/directory").catch(() => null) : null),
    [Boolean(page)],
  );
  const [exportState, setExportState] = useState<{ status: "idle" | "running" | "done"; count?: number }>({
    status: "idle",
  });
  const [problems, setProblems] = useState<string[]>([]);

  const shownApps: AppOption[] =
    scope && scope !== "org"
      ? scope.apps.map((id) => apps.data?.find((app) => app.id === id) ?? { id, name: id })
      : (apps.data ?? []);
  const rows = [...(page?.items ?? []), ...extra];
  const update = (change: Partial<AuditView>) => {
    setView((current) => ({ ...(current ?? EMPTY_VIEW), ...change }));
    setExportState({ status: "idle" });
    setProblems([]);
  };

  async function loadMore() {
    if (!next || !filters) return;
    setLoadingMore(true);
    try {
      const more = await api<AuditPage>(`/audit${query({ ...filters, limit: 50, cursor: next })}`);
      setExtra((current) => [...current, ...more.items]);
      setNext(more.next);
    } finally {
      setLoadingMore(false);
    }
  }

  async function exportCsv() {
    if (!filters) return;
    setExportState({ status: "running" });
    setProblems([]);
    try {
      const response = await fetch(`${base}/audit/export${query(filters)}`, {
        headers: orgId ? { "x-core-platform-org": orgId } : {},
        credentials: "same-origin",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
        setProblems([
          body.error === "export_too_large"
            ? "These filters match more than 1,000,000 records, too many to export at once. Narrow the date range and export each part."
            : (body.message ?? "The export couldn't be made. Try again."),
        ]);
        setExportState({ status: "idle" });
        return;
      }
      const count = Number(response.headers.get("x-record-count") ?? "0");
      const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "audit.csv";
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExportState({ status: "done", count });
    } catch (error) {
      setProblems([error instanceof Error ? error.message : String(error)]);
      setExportState({ status: "idle" });
    }
  }

  const hrefOf = (change: Partial<AuditView>) =>
    view
      ? `${typeof window === "undefined" ? "" : window.location.pathname}${searchOfView({ ...view, ...change, record: "" }, typeof window === "undefined" ? "" : window.location.search)}`
      : "";
  const actorChange = (record: AuditRecord): Partial<AuditView> => ({
    actorType: record.actor.type,
    actorId: record.actor.type === "system" ? "" : (record.actor.id ?? ""),
  });
  const resourceChange = (record: AuditRecord): Partial<AuditView> | null =>
    record.resource.type ? { resourceType: record.resource.type, resourceId: record.resource.id ?? "" } : null;

  const columns: DataTableColumn<AuditRecord>[] = [
    {
      id: "time",
      header: "Time",
      accessor: (record) => record.at,
      cell: (record) => (
        <button
          type="button"
          className="text-start whitespace-nowrap tabular-nums underline-offset-4 hover:underline"
          title={formatUtc(record.at)}
          onClick={() => update({ record: record.id })}
        >
          {formatLocal(record.at)}
        </button>
      ),
      hideable: false,
    },
    { id: "kind", header: "Kind", accessor: (record) => KIND_LABELS[record.kind] },
    {
      id: "actor",
      header: "Actor",
      accessor: (record) => actorText(record.actor),
      cell: (record) => (
        <span className="flex min-w-0 flex-col">
          <span className="max-w-56 truncate" title={actorText(record.actor)}>
            {actorText(record.actor)}
          </span>
          <span className="text-muted-foreground text-xs">{ACTOR_LABELS[record.actor.type]}</span>
        </span>
      ),
    },
    {
      id: "action",
      header: "Action",
      accessor: (record) => record.actionLabel ?? record.action,
      cell: (record) => (
        <span className="flex min-w-0 flex-col">
          <span>{record.actionLabel ?? record.action}</span>
          {record.actionLabel ? <span className="text-muted-foreground font-mono text-xs">{record.action}</span> : null}
        </span>
      ),
    },
    {
      id: "resource",
      header: "Resource",
      accessor: (record) => resourceText(record),
      cell: (record) => (
        <span className="block max-w-56 truncate" title={record.resource.id ?? undefined}>
          {resourceText(record)}
        </span>
      ),
    },
    { id: "app", header: "App", accessor: (record) => (record.app ? (record.app.name ?? record.app.id) : "None") },
    {
      id: "decision",
      header: "Decision",
      accessor: (record) => record.decision ?? "",
      cell: (record) => <DecisionBadge decision={record.decision} />,
    },
    { id: "source", header: "Source", accessor: (record) => record.source },
  ];

  const range = view ? rangeOfView(view) : null;
  const actorValue = view?.actorType ? `${view.actorType}:${view.actorId}` : "";
  const people = (directory.data?.principals ?? []).filter((principal) => principal.type !== "team");
  const actorKnown =
    !view?.actorType ||
    view.actorType === "system" ||
    people.some((principal) => principal.type === view.actorType && principal.id === view.actorId);
  const actions = (definition.data?.modules ?? []).flatMap((module) => [
    ...module.actions.map((action) => ({ id: action.id, label: `${module.label}: ${action.label}` })),
    ...(module.events ?? []).map((event) => ({ id: event.id, label: `${module.label}: ${event.label}` })),
  ]);
  // Feature 011: modules that record events, for the Module filter. Shown only when one does, or one is chosen.
  const eventModules = (definition.data?.modules ?? []).filter((module) => (module.events ?? []).length > 0);
  const types = (definition.data?.modules ?? []).flatMap((module) =>
    module.resourceTypes.map((type) => ({ id: type.cedarType, label: `${module.label}: ${type.label}` })),
  );
  const filtered = Boolean(
    view &&
      (view.from ||
        view.to ||
        view.kind ||
        view.module ||
        view.decision ||
        view.app ||
        view.actorType ||
        view.action ||
        view.resourceType),
  );
  const exportLabel =
    exportState.status === "running"
      ? "Exporting…"
      : `Export ${rows.length.toLocaleString()}${next ? "+" : ""} ${rows.length === 1 && !next ? "record" : "records"}`;

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Audit log</CardTitle>
        <CardDescription className="max-w-md leading-snug">
          Authorization decisions, admin changes and sign-ins in this org. Times are in your timezone; hover for UTC.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {page ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void exportCsv()}
              disabled={exportState.status === "running"}
            >
              <DownloadIcon data-icon="inline-start" />
              {exportLabel}
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {list.data && "notFound" in list.data ? (
          <Nothing title="Not available">You don't have access to the audit log in this org.</Nothing>
        ) : null}
        {scope && scope !== "org" ? (
          <Alert>
            <AlertDescription>{`Showing records for: ${shownApps.map((app) => app.name).join(", ")}`}</AlertDescription>
          </Alert>
        ) : null}
        {view && !(list.data && "notFound" in list.data) ? (
          <fieldset className="flex flex-wrap items-end gap-2">
            <legend className="sr-only">Filters</legend>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-xs font-medium">Dates</legend>
              <div>
                {range ? (
                  <DateRangeFilter
                    value={range}
                    presets={presets()}
                    onChange={(value) =>
                      update(
                        value ? { from: dayOf(value.from), to: dayOf(value.to ?? value.from) } : { from: "", to: "" },
                      )
                    }
                  />
                ) : null}
              </div>
            </fieldset>
            <Labelled id="audit-kind" label="Kind">
              <NativeSelect
                id="audit-kind"
                size="sm"
                value={view.kind}
                onChange={(e) => update({ kind: e.target.value })}
              >
                <NativeSelectOption value="">Every kind</NativeSelectOption>
                <NativeSelectOption value="authorization">Decisions</NativeSelectOption>
                <NativeSelectOption value="admin_change">Admin changes</NativeSelectOption>
                <NativeSelectOption value="authentication">Sign-ins</NativeSelectOption>
                <NativeSelectOption value="module_event">Module events</NativeSelectOption>
              </NativeSelect>
            </Labelled>
            {eventModules.length > 0 || view.module ? (
              <Labelled id="audit-module" label="Module">
                <NativeSelect
                  id="audit-module"
                  size="sm"
                  value={view.module}
                  onChange={(e) => update({ module: e.target.value })}
                >
                  <NativeSelectOption value="">Every module</NativeSelectOption>
                  {view.module && !eventModules.some((module) => module.id === view.module) ? (
                    <NativeSelectOption value={view.module}>{view.module}</NativeSelectOption>
                  ) : null}
                  {eventModules.map((module) => (
                    <NativeSelectOption key={module.id} value={module.id}>
                      {module.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Labelled>
            ) : null}
            <Labelled id="audit-decision" label="Decision">
              <NativeSelect
                id="audit-decision"
                size="sm"
                value={view.decision}
                onChange={(e) => update({ decision: e.target.value })}
              >
                <NativeSelectOption value="">Any decision</NativeSelectOption>
                <NativeSelectOption value="allow">Allowed</NativeSelectOption>
                <NativeSelectOption value="deny">Denied</NativeSelectOption>
              </NativeSelect>
            </Labelled>
            <Labelled id="audit-app" label="App">
              <NativeSelect id="audit-app" size="sm" value={view.app} onChange={(e) => update({ app: e.target.value })}>
                <NativeSelectOption value="">
                  {scope === "org" ? "The org and every App" : "Every App shown"}
                </NativeSelectOption>
                {shownApps.map((app) => (
                  <NativeSelectOption key={app.id} value={app.id}>
                    {app.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Labelled>
            <Labelled id="audit-actor" label="Actor">
              <NativeSelect
                id="audit-actor"
                size="sm"
                className="max-w-64"
                value={actorValue}
                onChange={(e) => {
                  const [type = "", id = ""] = e.target.value.split(":");
                  update({ actorType: type, actorId: id });
                }}
              >
                <NativeSelectOption value="">Anyone</NativeSelectOption>
                <NativeSelectOption value="system:">System</NativeSelectOption>
                {actorKnown ? null : (
                  <NativeSelectOption
                    value={actorValue}
                  >{`${ACTOR_LABELS[view.actorType as "user"] ?? "Actor"}: ${view.actorId}`}</NativeSelectOption>
                )}
                {people.map((principal) => (
                  <NativeSelectOption
                    key={`${principal.type}:${principal.id}`}
                    value={`${principal.type}:${principal.id}`}
                  >
                    {`${ACTOR_LABELS[principal.type as "user"]}: ${principal.label}`}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Labelled>
            <Labelled id="audit-action" label="Action">
              <TextFilter
                id="audit-action"
                className="h-7 w-56"
                list="audit-actions"
                placeholder="Any action"
                value={view.action}
                onApply={(value) => update({ action: value })}
              />
              <datalist id="audit-actions">
                {actions.map((action) => (
                  <option key={action.id} value={action.id}>
                    {action.label}
                  </option>
                ))}
              </datalist>
            </Labelled>
            <Labelled id="audit-resource-type" label="Resource type">
              <TextFilter
                id="audit-resource-type"
                className="h-7 w-48"
                list="audit-resource-types"
                placeholder="Any type"
                value={view.resourceType}
                onApply={(value) => update({ resourceType: value, ...(value ? {} : { resourceId: "" }) })}
              />
              <datalist id="audit-resource-types">
                {types.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.label}
                  </option>
                ))}
              </datalist>
            </Labelled>
            <Labelled id="audit-resource-id" label="Resource ID">
              <TextFilter
                id="audit-resource-id"
                className="h-7 w-48"
                placeholder={view.resourceType ? "Any ID" : "Choose a type first"}
                disabled={!view.resourceType}
                value={view.resourceId}
                onApply={(value) => update({ resourceId: value })}
              />
            </Labelled>
            {filtered ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => update({ ...EMPTY_VIEW })}
                aria-label="Clear the filters"
              >
                <FilterXIcon data-icon="inline-start" />
                Clear
              </Button>
            ) : null}
          </fieldset>
        ) : null}
        {view && !view.from && !view.to && page ? (
          <p className="text-muted-foreground text-xs">{`Showing the last ${DEFAULT_DAYS} days.`}</p>
        ) : null}
        <Problems title="The export wasn't made" items={problems} />
        {exportState.status === "done" ? (
          <p className="text-muted-foreground text-sm" role="status">
            {`Downloaded ${exportState.count?.toLocaleString() ?? 0} ${exportState.count === 1 ? "record" : "records"}.`}
          </p>
        ) : null}
        {(list.status === "loading" && !list.data) || !view ? <Loading label="Loading the audit log" /> : null}
        {list.status === "error" ? <LoadError message={list.error ?? ""} onRetry={list.reload} /> : null}
        {page ? (
          <DataTable
            caption="Audit records"
            hideSearch
            columns={columns}
            getRowId={(record) => record.id}
            rows={rows}
            pageSizes={[100]}
            emptyMessage="No records match these filters. Try a wider date range."
            rowActions={(record) => (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`View the record from ${formatLocal(record.at)}`}
                onClick={() => update({ record: record.id })}
              >
                View
              </Button>
            )}
          />
        ) : null}
        {next ? (
          <div>
            <Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
              Load more
            </Button>
          </div>
        ) : null}
      </CardContent>
      {view?.record && page ? (
        <RecordSheet
          recordId={view.record}
          apiBase={props.apiBase}
          onOpenChange={(open) => {
            if (!open) update({ record: "" });
          }}
          actorHref={(record) => hrefOf(actorChange(record))}
          resourceHref={(record) => {
            const change = resourceChange(record);
            return change ? hrefOf(change) : null;
          }}
          onFilterActor={(record) => update({ ...actorChange(record), record: "" })}
          onFilterResource={(record) => {
            const change = resourceChange(record);
            if (change) update({ ...change, record: "" });
          }}
        />
      ) : null}
    </Card>
  );
}
