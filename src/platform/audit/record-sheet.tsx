"use client";

/**
 * One audit record (008 US2; FR-016, FR-017): every field; for decisions the deciding role, permission set and rule;
 * for list pages each item's decision; for admin changes before and after, redacted on the server. Never policy text.
 */
import type { ReactNode } from "react";

import {
  Badge,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { useDirectoryApi } from "../directory/api";
import { LoadError, Loading } from "../directory/parts";
import {
  ACTOR_LABELS,
  type AuditRecord,
  type AuditRecordDetail,
  actorText,
  formatLocal,
  formatUtc,
  KIND_LABELS,
} from "./types";

export function DecisionBadge({ decision }: { decision: "allow" | "deny" | null }) {
  if (!decision) return <span className="text-muted-foreground">None</span>;
  return decision === "allow" ? (
    <Badge variant="secondary">Allowed</Badge>
  ) : (
    <Badge variant="destructive">Denied</Badge>
  );
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

function Code({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <pre className="bg-muted text-foreground max-h-64 overflow-auto rounded-md p-2 font-mono text-xs break-all whitespace-pre-wrap">
        {json(value)}
      </pre>
    </div>
  );
}

function Section(props: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={props.id} className="flex flex-col gap-2">
      <h3 id={props.id} className="text-sm font-medium">
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

export function RecordSheet(props: {
  recordId: string;
  apiBase?: string | undefined;
  onOpenChange: (open: boolean) => void;
  /** Filters the list by the record's actor or resource. */
  actorHref: (record: AuditRecord) => string | null;
  resourceHref: (record: AuditRecord) => string | null;
  onFilterActor: (record: AuditRecord) => void;
  onFilterResource: (record: AuditRecord) => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const loaded = useLoad(
    () => api<AuditRecordDetail>(`/audit/${encodeURIComponent(props.recordId)}`),
    [props.recordId],
  );
  const record = loaded.data;
  const { before, after, ...rest } = (record?.details ?? {}) as { before?: unknown; after?: unknown } & Record<
    string,
    unknown
  >;
  const actorHref = record ? props.actorHref(record) : null;
  const resourceHref = record ? props.resourceHref(record) : null;

  return (
    <Sheet open onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>{record ? (record.actionLabel ?? record.action) : "Audit record"}</SheetTitle>
          <SheetDescription>
            {record ? `${KIND_LABELS[record.kind]}, ${formatLocal(record.at)}` : "Loading the record."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          {loaded.status === "loading" && !record ? <Loading label="Loading the record" /> : null}
          {loaded.status === "error" ? <LoadError message={loaded.error ?? ""} onRetry={loaded.reload} /> : null}
          {record ? (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Time</dt>
                <dd className="tabular-nums">
                  {formatLocal(record.at)} <span className="text-muted-foreground">({formatUtc(record.at)})</span>
                </dd>
                <dt className="text-muted-foreground">Kind</dt>
                <dd>{KIND_LABELS[record.kind]}</dd>
                {record.module ? (
                  <>
                    <dt className="text-muted-foreground">Module</dt>
                    <dd className="break-all">{record.module.label}</dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">Actor</dt>
                <dd className="break-all">
                  {`${ACTOR_LABELS[record.actor.type]}: ${actorText(record.actor)}`}
                  {record.actor.id ? (
                    <span className="text-muted-foreground block text-xs">{record.actor.id}</span>
                  ) : null}
                </dd>
                <dt className="text-muted-foreground">Action</dt>
                <dd className="break-all">
                  {record.actionLabel ?? record.action}
                  {record.actionLabel ? (
                    <span className="text-muted-foreground block font-mono text-xs">{record.action}</span>
                  ) : null}
                </dd>
                <dt className="text-muted-foreground">Resource</dt>
                <dd className="break-all">
                  {record.resource.type ? (
                    <>
                      {record.resource.label ?? record.resource.id ?? ""}
                      <span className="text-muted-foreground block font-mono text-xs">
                        {record.resource.type}
                        {record.resource.id ? ` ${record.resource.id}` : ""}
                      </span>
                    </>
                  ) : (
                    "None"
                  )}
                </dd>
                <dt className="text-muted-foreground">App</dt>
                <dd>{record.app ? (record.app.name ?? record.app.id) : "None"}</dd>
                <dt className="text-muted-foreground">Decision</dt>
                <dd>
                  <DecisionBadge decision={record.decision} />
                </dd>
                <dt className="text-muted-foreground">Source</dt>
                <dd>{record.source}</dd>
                <dt className="text-muted-foreground">Record</dt>
                <dd className="font-mono text-xs break-all">{record.id}</dd>
              </dl>
              <div className="flex flex-wrap gap-4 text-sm">
                {actorHref ? (
                  <a
                    className="text-primary underline-offset-4 hover:underline"
                    href={actorHref}
                    onClick={(event) => {
                      event.preventDefault();
                      props.onFilterActor(record);
                    }}
                  >
                    Filter by this actor
                  </a>
                ) : null}
                {resourceHref ? (
                  <a
                    className="text-primary underline-offset-4 hover:underline"
                    href={resourceHref}
                    onClick={(event) => {
                      event.preventDefault();
                      props.onFilterResource(record);
                    }}
                  >
                    Filter by this resource
                  </a>
                ) : null}
              </div>
              {record.kind === "authorization" && record.items.length === 0 ? (
                <>
                  <Separator />
                  <Section id="audit-reasons" title="Why">
                    {record.reasons.length === 0 ? (
                      <p className="text-muted-foreground text-sm">
                        {record.decision === "deny" ? "No rule allowed it." : "No reasons were recorded."}
                      </p>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Role</TableHead>
                            <TableHead>Permission set</TableHead>
                            <TableHead>Rule</TableHead>
                            <TableHead>Effect</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {record.reasons.map((reason, index) => (
                            <TableRow key={`${reason.rule}-${index}`}>
                              <TableCell>{reason.role ?? "None"}</TableCell>
                              <TableCell>{reason.permissionSet ?? "None"}</TableCell>
                              <TableCell className="whitespace-normal">{reason.rule ?? "None"}</TableCell>
                              <TableCell>{reason.effect === "allow" ? "Allow" : "Deny"}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </Section>
                </>
              ) : null}
              {record.items.length > 0 ? (
                <>
                  <Separator />
                  <Section id="audit-items" title={`${record.items.length} items on this page`}>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Resource</TableHead>
                          <TableHead>Action</TableHead>
                          <TableHead>Decision</TableHead>
                          <TableHead>Rules</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {record.items.map((item, index) => (
                          <TableRow key={`${item.resourceType}-${item.resourceId}-${index}`}>
                            <TableCell className="font-mono text-xs break-all whitespace-normal">
                              {`${item.resourceType} ${item.resourceId}`}
                            </TableCell>
                            <TableCell className="font-mono text-xs">{item.action}</TableCell>
                            <TableCell>
                              <DecisionBadge decision={item.allowed ? "allow" : "deny"} />
                            </TableCell>
                            <TableCell className="whitespace-normal">
                              {item.rules.length ? item.rules.join("; ") : "None"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Section>
                </>
              ) : null}
              {before !== undefined || after !== undefined ? (
                <>
                  <Separator />
                  <Section id="audit-change" title="Change">
                    <div className="grid gap-2 md:grid-cols-2">
                      <Code label="Before" value={before ?? null} />
                      <Code label="After" value={after ?? null} />
                    </div>
                  </Section>
                </>
              ) : null}
              {Object.keys(rest).length > 0 ? (
                <>
                  <Separator />
                  <Section id="audit-details" title="Details">
                    <Code label="Recorded with it (secrets removed)" value={rest} />
                  </Section>
                </>
              ) : null}
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
