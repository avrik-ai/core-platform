"use client";

/**
 * The Policy simulator and Effective permissions screens (004 FR-029 to FR-031, FR-037). They answer "can this
 * principal do this?" with the decision and the role, permission set and rule behind it, using the same check as real
 * requests. The simulator follows the users screen's dialogs and the template's card and form layout; the grid follows
 * the playground's audit-log screen.
 */
import { useState } from "react";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "../../ui/index";
import { type Definition, type Directory, type PrincipalRef, type ScreenProps, useApi, useLoad } from "./api";
import { LoadError, Loading, Nothing, PrincipalPicker, Problems, ScopePicker } from "./parts";

type Explanation = {
  decision: "allow" | "deny";
  reasons: { kind: string; role?: string; permissionSet?: string; rule?: string; via?: string }[];
};
type Grid = {
  modules: {
    id: string;
    label: string;
    actions: { action: string; label: string; state: "allowed" | "some" | "denied"; limits?: string[] }[];
  }[];
};

export function PolicySimulatorScreen(props: ScreenProps = {}) {
  const api = useApi(props.apiBase);
  const definition = useLoad(() => api<Definition>("/definition"), []);
  const directory = useLoad(() => api<Directory>("/directory"), []);
  const [principal, setPrincipal] = useState<PrincipalRef | null>(props.initial?.principal ?? null);
  const [action, setAction] = useState("");
  const [appId, setAppId] = useState<string | null>(props.initial?.appId ?? null);
  const [resourceId, setResourceId] = useState("");
  const [attributes, setAttributes] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Explanation | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  if (definition.status === "loading" || directory.status === "loading")
    return <Loading label="Loading the simulator" />;
  if (definition.status === "error" || directory.status === "error")
    return (
      <LoadError
        message={definition.error ?? directory.error ?? ""}
        onRetry={() => (definition.reload(), directory.reload())}
      />
    );
  const modules = (definition.data as Definition).modules;
  const chosen = modules
    .flatMap((m) => m.actions.map((a) => ({ module: m, action: a })))
    .find((entry) => entry.action.id === action);
  const type = chosen?.module.resourceTypes.find((t) => chosen.action.resourceTypes.includes(t.name));

  async function run() {
    if (!principal || !chosen || !type) return;
    setBusy(true);
    setProblems([]);
    setResult(null);
    const resource =
      type.cedarType === "platform::Org"
        ? { type: "platform::Org" }
        : type.cedarType === "platform::App"
          ? { type: "platform::App", id: appId }
          : {
              type: type.cedarType,
              id: resourceId || "simulated",
              appId,
              ...(Object.keys(attributes).length ? { attributes } : {}),
            };
    try {
      setResult(await api<Explanation>("/simulate", { json: { principal, action, resource } }));
    } catch (error) {
      setProblems([error instanceof Error ? error.message : String(error)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">Policy simulator</CardTitle>
        <CardDescription className="max-w-md leading-snug">
          Check what a person, team or service account could do, and why.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <FieldGroup className="grid gap-3 sm:grid-cols-2">
          <PrincipalPicker
            id="simulate-principal"
            directory={directory.data as Directory}
            value={principal}
            onChange={setPrincipal}
            label="Who"
          />
          <Field>
            <FieldLabel htmlFor="simulate-action">Action</FieldLabel>
            <NativeSelect
              id="simulate-action"
              value={action}
              onChange={(e) => (setAction(e.target.value), setAttributes({}))}
            >
              <NativeSelectOption value="">Choose…</NativeSelectOption>
              {modules.map((m) => (
                <optgroup key={m.id} label={m.label}>
                  {m.actions.map((a) => (
                    <NativeSelectOption key={a.id} value={a.id}>
                      {a.label}
                    </NativeSelectOption>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          </Field>
          {type && type.cedarType !== "platform::Org" ? (
            <ScopePicker
              id="simulate-app"
              apps={(directory.data as Directory).apps}
              value={appId}
              onChange={setAppId}
              allowOrg={type.scope === "org-or-app"}
              label="App"
            />
          ) : null}
          {type && !type.cedarType.startsWith("platform::") ? (
            <Field>
              <FieldLabel htmlFor="simulate-resource">{`${type.label} id`}</FieldLabel>
              <Input
                id="simulate-resource"
                value={resourceId}
                onChange={(e) => setResourceId(e.target.value)}
                placeholder="Optional"
              />
            </Field>
          ) : null}
          {type?.attributes.map((attribute) => (
            <Field key={attribute.name}>
              <FieldLabel htmlFor={`simulate-attr-${attribute.name}`}>{attribute.label}</FieldLabel>
              <NativeSelect
                id={`simulate-attr-${attribute.name}`}
                value={attributes[attribute.name] ?? ""}
                onChange={(e) =>
                  setAttributes(({ [attribute.name]: _old, ...rest }) =>
                    e.target.value ? { ...rest, [attribute.name]: e.target.value } : rest,
                  )
                }
              >
                <NativeSelectOption value="">Not set</NativeSelectOption>
                {(attribute.values ?? []).map((option) => (
                  <NativeSelectOption key={option.value} value={option.value}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          ))}
        </FieldGroup>
        <Button
          className="self-start"
          onClick={run}
          disabled={
            busy ||
            !principal ||
            !chosen ||
            (type?.cedarType !== "platform::Org" && type?.scope !== "org-or-app" && !appId)
          }
        >
          Simulate
        </Button>
        <Problems title="The simulation couldn't run" items={problems} />
        {result ? (
          <section aria-labelledby="decision" className="flex flex-col gap-2 rounded-md border p-4" role="status">
            <h3 id="decision" className="font-medium">
              <Badge variant={result.decision === "allow" ? "default" : "destructive"}>
                {result.decision === "allow" ? "Allow" : "Deny"}
              </Badge>
            </h3>
            {result.reasons.length === 0 ? (
              <p className="text-sm">No rule allows this.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {result.reasons.map((reason) => (
                  <li key={`${reason.kind}:${reason.permissionSet}:${reason.rule}`}>
                    {reason.kind === "guardrail"
                      ? `Guardrail ${reason.permissionSet}: `
                      : reason.kind === "system"
                        ? ""
                        : `${reason.role ?? "A role"}, permission set ${reason.permissionSet}: `}
                    {reason.rule}
                    {reason.via ? <span className="text-muted-foreground">{` (${reason.via})`}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}

type Row = { id: string; module: string; label: string; state: "allowed" | "some" | "denied"; limits?: string[] };
const STATES = { allowed: "Allowed", some: "Allowed on some", denied: "Not allowed" } as const;

export function EffectivePermissionsScreen(props: ScreenProps = {}) {
  const api = useApi(props.apiBase);
  const directory = useLoad(() => api<Directory>("/directory"), []);
  const [principal, setPrincipal] = useState<PrincipalRef | null>(props.initial?.principal ?? null);
  const [appId, setAppId] = useState<string | null>(props.initial?.appId ?? null);
  const grid = useLoad(
    () =>
      principal
        ? api<Grid>(
            `/effective?principalType=${principal.type}&principalId=${principal.id}${appId ? `&app=${appId}` : ""}`,
          )
        : Promise.resolve(null),
    [principal?.type, principal?.id, appId],
  );
  const rows: Row[] = grid.data
    ? grid.data.modules.flatMap((m) =>
        m.actions.map((a) => ({
          id: a.action,
          module: m.label,
          label: a.label,
          state: a.state,
          ...(a.limits ? { limits: a.limits } : {}),
        })),
      )
    : [];
  const columns: DataTableColumn<Row>[] = [
    {
      id: "module",
      header: "Module",
      accessor: (row) => row.module,
      filter: { options: [...new Set(rows.map((r) => r.module))].map((m) => ({ label: m, value: m })) },
    },
    { id: "label", header: "Action", accessor: (row) => row.label, sortable: true },
    {
      id: "state",
      header: "Access",
      accessor: (row) => STATES[row.state],
      cell: (row) => (
        <Badge variant={row.state === "allowed" ? "default" : row.state === "some" ? "secondary" : "outline"}>
          {STATES[row.state]}
        </Badge>
      ),
      filter: { options: Object.values(STATES).map((label) => ({ label, value: label })) },
    },
    {
      id: "limits",
      header: "Limited to",
      accessor: (row) => row.limits?.join(" ") ?? "",
      cell: (row) => <span className="text-muted-foreground text-xs">{row.limits?.join(" ") ?? ""}</span>,
    },
  ];
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">Effective permissions</CardTitle>
        <CardDescription className="max-w-md leading-snug">
          Everything a person, team or service account can do, for the whole org or one App.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {directory.status === "loading" ? <Loading label="Loading" /> : null}
        {directory.status === "error" ? <LoadError message={directory.error ?? ""} onRetry={directory.reload} /> : null}
        {directory.data ? (
          <FieldGroup className="grid gap-3 sm:grid-cols-2">
            <PrincipalPicker
              id="effective-principal"
              directory={directory.data}
              value={principal}
              onChange={setPrincipal}
              label="Who"
            />
            <ScopePicker id="effective-scope" apps={directory.data.apps} value={appId} onChange={setAppId} />
          </FieldGroup>
        ) : null}
        {!principal ? (
          <Nothing title="Choose someone">Pick a user, team or service account to see what they can do.</Nothing>
        ) : (
          <DataTable
            caption="Effective permissions"
            pageSizes={[100, 200]}
            columns={columns}
            getRowId={(row) => row.id}
            rows={rows}
            emptyMessage="No actions to show."
            {...(grid.status === "loading" ? { status: "loading" as const } : {})}
            {...(grid.status === "error"
              ? {
                  status: "error" as const,
                  errorMessage: "Effective permissions couldn't be loaded.",
                  onRetry: grid.reload,
                }
              : {})}
          />
        )}
      </CardContent>
    </Card>
  );
}
