"use client";

import { useMemo, useState } from "react";

/**
 * The Permission sets screen: the design doc's Policies screen (004 FR-022 to FR-028, FR-037). Admins build rules from
 * module labels, review a plain-language summary, the changes and who is affected before saving, and roll back.
 * No Cedar is ever shown. Lists follow the playground's users screen; the editor follows its dialogs and the
 * template's card and form layout.
 */
import { PlusIcon, Trash2Icon } from "lucide-react";

import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  DataTable,
  type DataTableColumn,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "../../ui/index";
import { useAccess } from "./access-provider";
import {
  AuthzApiError,
  type Definition,
  type Directory,
  type RuleKindView,
  type ScreenProps,
  useApi,
  useLoad,
} from "./api";
import { LoadError, Loading, Problems } from "./parts";

/** A condition: its kind and the fields that kind defines (feature 012). Kinds come from the definition. */
type Condition = { kind: string; [field: string]: unknown };
type Rule = {
  effect: "allow" | "deny";
  module: string;
  resourceType: string;
  actions: string[] | "all";
  scope: { kind: "assigned" } | { kind: "apps"; appIds: string[] } | { kind: "resources"; resourceIds: string[] };
  conditions: Condition[];
};
type Guardrail = { apps: "all" | string[]; exemptRoleIds: string[] };
type SetSummary = {
  id: string;
  name: string;
  description: string | null;
  kind: "role" | "guardrail";
  builtIn: boolean;
  moduleId: string | null;
  currentVersion: number;
  roles: number;
  updatedAt: string;
};
type SetDetail = SetSummary & {
  version: {
    version: number;
    rules: Rule[];
    guardrail: Guardrail | null;
    summary: string;
    author: string | null;
    createdAt: string;
    rolledBackFrom: number | null;
  };
  versions: { version: number; author: string | null; createdAt: string; rolledBackFrom: number | null }[];
  includedIn: { id: string; name: string }[];
  markers: { ruleIndex: number; reason: string }[];
};
type Preview = {
  summary: string[];
  changes: { kind: string; summary: string }[];
  affected: { roles: { id: string; name: string }[]; users: number; teams: number; serviceAccounts: number };
  problems: string[];
  warnings: string[];
};
type Role = { id: string; name: string };

const blankRule = (definition: Definition, kind: "role" | "guardrail"): Rule => {
  const module = definition.modules.find((m) => m.id !== "platform") ?? definition.modules[0];
  const type = module?.resourceTypes[0];
  return {
    effect: kind === "guardrail" ? "deny" : "allow",
    module: module?.id ?? "",
    resourceType: type?.name ?? "",
    actions: [],
    scope: { kind: "assigned" },
    conditions: [],
  };
};

const splitList = (value: string) =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

function RuleEditor(props: {
  index: number;
  rule: Rule;
  kind: "role" | "guardrail";
  definition: Definition;
  apps: Directory["apps"];
  readOnly?: string | undefined;
  onChange: (rule: Rule) => void;
  onRemove: () => void;
}) {
  const { rule, definition, index } = props;
  const module = definition.modules.find((m) => m.id === rule.module);
  const type = module?.resourceTypes.find((t) => t.name === rule.resourceType);
  const actions = module?.actions.filter((action) => action.resourceTypes.includes(rule.resourceType)) ?? [];
  const id = (part: string) => `rule-${index}-${part}`;
  const set = (patch: Partial<Rule>) => props.onChange({ ...rule, ...patch });
  const kinds = definition.ruleKinds ?? [];
  // Conditions whose fields aren't all filled in yet, kept here until they are, so filling one field doesn't lose
  // another (feature 012).
  const [drafts, setDrafts] = useState<Record<string, Condition>>({});
  const available = new Set(kinds.map((kind) => kind.kind));
  const conditionOf = (kind: string) => rule.conditions.find((c) => c.kind === kind);
  const withCondition = (kind: string, next: Condition | null) =>
    set({ conditions: [...rule.conditions.filter((c) => c.kind !== kind), ...(next ? [next] : [])] });
  /** Sets one field of a kind's condition, keeping the condition only once every field has a value. */
  const setField = (kind: RuleKindView, name: string, value: string | string[]) => {
    const next: Condition = { ...(drafts[kind.kind] ?? conditionOf(kind.kind) ?? {}), kind: kind.kind, [name]: value };
    setDrafts((current) => ({ ...current, [kind.kind]: next }));
    const complete = kind.fields.every(
      (field) =>
        field.type === "none" ||
        (Array.isArray(next[field.name]) ? (next[field.name] as string[]).length > 0 : Boolean(next[field.name])),
    );
    withCondition(kind.kind, complete ? next : null);
  };

  if (props.readOnly) {
    return (
      <Card size="sm">
        <CardContent className="flex items-center justify-between gap-2 text-sm">
          <span>{`Rule ${index + 1}: ${rule.module} / ${rule.resourceType}`}</span>
          <Badge variant="secondary">{props.readOnly}</Badge>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card size="sm">
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle className="text-sm">{`Rule ${index + 1}`}</CardTitle>
        <Button size="icon-xs" variant="ghost" onClick={props.onRemove} aria-label={`Remove rule ${index + 1}`}>
          <Trash2Icon />
        </Button>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor={id("effect")}>Effect</FieldLabel>
              <NativeSelect
                id={id("effect")}
                value={rule.effect}
                onChange={(e) => set({ effect: e.target.value as Rule["effect"] })}
                disabled={props.kind === "guardrail"}
              >
                <NativeSelectOption value="allow">Allow</NativeSelectOption>
                <NativeSelectOption value="deny">Deny</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={id("module")}>Module</FieldLabel>
              <NativeSelect
                id={id("module")}
                value={rule.module}
                onChange={(e) => {
                  const next = definition.modules.find((m) => m.id === e.target.value);
                  set({
                    module: e.target.value,
                    resourceType: next?.resourceTypes[0]?.name ?? "",
                    actions: [],
                    conditions: [],
                  });
                }}
              >
                {definition.modules.map((m) => (
                  <NativeSelectOption key={m.id} value={m.id}>
                    {m.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={id("type")}>Resource type</FieldLabel>
              <NativeSelect
                id={id("type")}
                value={rule.resourceType}
                onChange={(e) => set({ resourceType: e.target.value, actions: [], conditions: [] })}
              >
                {module?.resourceTypes.map((t) => (
                  <NativeSelectOption key={t.name} value={t.name}>
                    {t.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Actions</legend>
            <div className="flex items-center gap-2">
              <Checkbox
                id={id("all")}
                checked={rule.actions === "all"}
                onCheckedChange={(checked) => set({ actions: checked ? "all" : [] })}
              />
              <Label htmlFor={id("all")}>All actions, including ones added later</Label>
            </div>
            {rule.actions !== "all"
              ? actions.map((action) => (
                  <div key={action.id} className="flex items-center gap-2">
                    <Checkbox
                      id={id(action.id)}
                      checked={(rule.actions as string[]).includes(action.id)}
                      onCheckedChange={(checked) =>
                        set({
                          actions: checked
                            ? [...(rule.actions as string[]), action.id]
                            : (rule.actions as string[]).filter((a) => a !== action.id),
                        })
                      }
                    />
                    <Label htmlFor={id(action.id)} title={action.description}>
                      {action.label}
                    </Label>
                  </div>
                ))
              : null}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={id("scope")}>Scope</FieldLabel>
              <NativeSelect
                id={id("scope")}
                value={rule.scope.kind}
                onChange={(e) =>
                  set({
                    scope:
                      e.target.value === "apps"
                        ? { kind: "apps", appIds: [] }
                        : e.target.value === "resources"
                          ? { kind: "resources", resourceIds: [] }
                          : { kind: "assigned" },
                  })
                }
              >
                <NativeSelectOption value="assigned">
                  {props.kind === "role" ? "Everywhere the role is assigned" : "Everywhere the guardrail applies"}
                </NativeSelectOption>
                <NativeSelectOption value="apps">Chosen Apps</NativeSelectOption>
                <NativeSelectOption value="resources">Chosen resources</NativeSelectOption>
              </NativeSelect>
            </Field>
            {rule.scope.kind === "apps" ? (
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 text-sm font-medium">Apps</legend>
                {props.apps.map((app) => {
                  const ids = (rule.scope as { appIds: string[] }).appIds;
                  return (
                    <div key={app.id} className="flex items-center gap-2">
                      <Checkbox
                        id={id(`app-${app.id}`)}
                        checked={ids.includes(app.id)}
                        onCheckedChange={(checked) =>
                          set({
                            scope: {
                              kind: "apps",
                              appIds: checked ? [...ids, app.id] : ids.filter((x) => x !== app.id),
                            },
                          })
                        }
                      />
                      <Label htmlFor={id(`app-${app.id}`)}>{app.name}</Label>
                    </div>
                  );
                })}
              </fieldset>
            ) : null}
            {rule.scope.kind === "resources" ? (
              <Field>
                <FieldLabel htmlFor={id("resources")}>Resource ids, separated by commas</FieldLabel>
                <Input
                  id={id("resources")}
                  value={rule.scope.resourceIds.join(", ")}
                  onChange={(e) => set({ scope: { kind: "resources", resourceIds: splitList(e.target.value) } })}
                />
              </Field>
            ) : null}
          </div>
          {kinds.length > 0 || rule.conditions.length > 0 ? (
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-1 text-sm font-medium">Conditions (all must hold)</legend>
              {rule.conditions
                .filter((condition) => !available.has(condition.kind))
                .map((condition) => (
                  <p key={condition.kind} className="text-muted-foreground text-sm" data-testid="unavailable-condition">
                    An unavailable condition ({condition.kind}), kept as it is.
                  </p>
                ))}
              {kinds.map((kind) => {
                const current = drafts[kind.kind] ?? conditionOf(kind.kind);
                if (kind.fields.every((field) => field.type === "none")) {
                  return (
                    <div key={kind.kind} className="flex items-center gap-2">
                      <Checkbox
                        id={id(`kind-${kind.kind}`)}
                        checked={Boolean(current)}
                        onCheckedChange={(checked) => withCondition(kind.kind, checked ? { kind: kind.kind } : null)}
                      />
                      <Label htmlFor={id(`kind-${kind.kind}`)}>{kind.label}</Label>
                    </div>
                  );
                }
                return (
                  <div key={kind.kind} className="grid grid-cols-2 gap-2">
                    {kind.fields.map((field) => {
                      const fieldId = id(`kind-${kind.kind}-${field.name}`);
                      const value = current?.[field.name];
                      if (field.type === "attribute") {
                        return (
                          <Field key={field.name}>
                            <FieldLabel htmlFor={fieldId}>{`${kind.label}: ${field.label}`}</FieldLabel>
                            <NativeSelect
                              id={fieldId}
                              value={typeof value === "string" ? value : ""}
                              onChange={(e) => setField(kind, field.name, e.target.value)}
                            >
                              <NativeSelectOption value="">Any</NativeSelectOption>
                              {(type?.attributes ?? []).map((option) => (
                                <NativeSelectOption key={option.name} value={option.name}>
                                  {option.label}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
                          </Field>
                        );
                      }
                      return (
                        <Field key={field.name}>
                          <FieldLabel htmlFor={fieldId}>{`${kind.label}: ${field.label}`}</FieldLabel>
                          <Input
                            id={fieldId}
                            value={Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : ""}
                            onChange={(e) =>
                              setField(
                                kind,
                                field.name,
                                field.type === "values" ? splitList(e.target.value) : e.target.value,
                              )
                            }
                          />
                        </Field>
                      );
                    })}
                  </div>
                );
              })}
            </fieldset>
          ) : null}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

function Editor(props: {
  kind: "role" | "guardrail";
  detail: SetDetail | null;
  definition: Definition;
  directory: Directory;
  roles: Role[];
  api: ReturnType<typeof useApi>;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { can } = useAccess();
  const { detail, definition } = props;
  const [name, setName] = useState(detail?.name ?? "");
  const [description, setDescription] = useState(detail?.description ?? "");
  const [rules, setRules] = useState<Rule[]>(detail?.version.rules ?? [blankRule(definition, props.kind)]);
  const [guardrail, setGuardrail] = useState<Guardrail>(
    detail?.version.guardrail ?? { apps: "all", exemptRoleIds: [] },
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const readOnly = detail?.builtIn === true;
  const markers = new Map(detail?.markers.map((marker) => [marker.ruleIndex, marker.reason]) ?? []);
  const draft = () => ({
    ...(detail ? { id: detail.id } : {}),
    kind: props.kind,
    name,
    ...(description ? { description } : {}),
    rules,
    ...(props.kind === "guardrail" ? { guardrail } : {}),
  });
  async function review() {
    setBusy(true);
    setProblems([]);
    try {
      setPreview(await props.api<Preview>("/permission-sets/preview", { json: draft() }));
    } catch (error) {
      setProblems([error instanceof Error ? error.message : String(error)]);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setProblems([]);
    try {
      await props.api("/permission-sets", {
        method: "PUT",
        json: { ...draft(), baseVersion: detail?.currentVersion ?? null },
      });
      props.onSaved();
    } catch (error) {
      if (error instanceof AuthzApiError && error.body.error === "stale")
        setProblems([
          "This permission set changed since you opened it. Close it and open it again to see the changes.",
        ]);
      else setProblems(error instanceof AuthzApiError ? (error.body.problems ?? [error.message]) : [String(error)]);
    } finally {
      setBusy(false);
    }
  }
  async function rollback(version: number) {
    if (!detail) return;
    setBusy(true);
    setProblems([]);
    try {
      await props.api(`/permission-sets/${detail.id}/rollback`, {
        json: { toVersion: version, baseVersion: detail.currentVersion },
      });
      props.onSaved();
    } catch (error) {
      setProblems([error instanceof Error ? error.message : String(error)]);
    } finally {
      setBusy(false);
    }
  }
  const canEdit = can("platform:policy:manage") && !readOnly;
  return (
    <Sheet open onOpenChange={(open) => !open && props.onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>
            {detail ? detail.name : props.kind === "guardrail" ? "New guardrail" : "New permission set"}
          </SheetTitle>
          <SheetDescription>
            {props.kind === "guardrail"
              ? "Deny rules that apply to everyone in their scope, except the roles you exempt."
              : "Rules that roles include. Review the summary before saving."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4">
          {readOnly ? (
            <p className="text-muted-foreground text-sm">
              Built-in permission sets can't be changed. Copy the role that uses it instead.
            </p>
          ) : null}
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="set-name">Name</FieldLabel>
              <Input
                id="set-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
                disabled={!canEdit}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="set-description">Description</FieldLabel>
              <Textarea
                id="set-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={1000}
                disabled={!canEdit}
              />
            </Field>
          </FieldGroup>
          {props.kind === "guardrail" ? (
            <Card size="sm">
              <CardHeader>
                <CardTitle className="text-sm">Where it applies and who is exempt</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2">
                <fieldset className="flex flex-col gap-1">
                  <legend className="mb-1 text-sm font-medium">Apps</legend>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="guardrail-all"
                      checked={guardrail.apps === "all"}
                      onCheckedChange={(checked) => setGuardrail({ ...guardrail, apps: checked ? "all" : [] })}
                      disabled={!canEdit}
                    />
                    <Label htmlFor="guardrail-all">The whole org</Label>
                  </div>
                  {guardrail.apps !== "all"
                    ? props.directory.apps.map((app) => {
                        const list = guardrail.apps as string[];
                        return (
                          <div key={app.id} className="flex items-center gap-2">
                            <Checkbox
                              id={`guardrail-app-${app.id}`}
                              checked={list.includes(app.id)}
                              onCheckedChange={(checked) =>
                                setGuardrail({
                                  ...guardrail,
                                  apps: checked ? [...list, app.id] : list.filter((x) => x !== app.id),
                                })
                              }
                              disabled={!canEdit}
                            />
                            <Label htmlFor={`guardrail-app-${app.id}`}>{app.name}</Label>
                          </div>
                        );
                      })
                    : null}
                </fieldset>
                <fieldset className="flex flex-col gap-1">
                  <legend className="mb-1 text-sm font-medium">Exempt roles</legend>
                  {!can("platform:guardrail:exempt") ? (
                    <p className="text-muted-foreground text-xs">Only an Org Owner can change exemptions.</p>
                  ) : null}
                  {props.roles.map((role) => (
                    <div key={role.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`exempt-${role.id}`}
                        checked={guardrail.exemptRoleIds.includes(role.id)}
                        onCheckedChange={(checked) =>
                          setGuardrail({
                            ...guardrail,
                            exemptRoleIds: checked
                              ? [...guardrail.exemptRoleIds, role.id]
                              : guardrail.exemptRoleIds.filter((x) => x !== role.id),
                          })
                        }
                        disabled={!canEdit || !can("platform:guardrail:exempt")}
                      />
                      <Label htmlFor={`exempt-${role.id}`}>{role.name}</Label>
                    </div>
                  ))}
                </fieldset>
              </CardContent>
            </Card>
          ) : null}
          <section aria-label="Rules" className="flex flex-col gap-3">
            {rules.map((rule, index) => (
              <RuleEditor
                // biome-ignore lint/suspicious/noArrayIndexKey: rules have no ids; their position is their identity here.
                key={index}
                index={index}
                rule={rule}
                kind={props.kind}
                definition={definition}
                apps={props.directory.apps}
                {...(markers.has(index)
                  ? { readOnly: markers.get(index) }
                  : readOnly || !canEdit
                    ? { readOnly: "Read only" }
                    : {})}
                onChange={(next) => setRules(rules.map((r, i) => (i === index ? next : r)))}
                onRemove={() => setRules(rules.filter((_, i) => i !== index))}
              />
            ))}
            {canEdit ? (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setRules([...rules, blankRule(definition, props.kind)])}
              >
                <PlusIcon data-icon="inline-start" />
                Add rule
              </Button>
            ) : null}
          </section>
          {preview ? (
            <Card size="sm" aria-label="Review">
              <CardHeader>
                <CardTitle className="text-sm">Review before saving</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <div>
                  <h3 className="font-medium">Summary</h3>
                  <ul className="list-disc pl-4" data-testid="summary">
                    {preview.summary.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="font-medium">Changes</h3>
                  {preview.changes.length ? (
                    <ul className="list-disc pl-4" data-testid="changes">
                      {preview.changes.map((change) => (
                        <li
                          key={`${change.kind}:${change.summary}`}
                        >{`${change.kind === "added" ? "Added" : change.kind === "removed" ? "Removed" : "Changed"}: ${change.summary}`}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">No changes.</p>
                  )}
                </div>
                <p data-testid="affected">
                  {`Affects ${preview.affected.roles.length} ${preview.affected.roles.length === 1 ? "role" : "roles"}${preview.affected.roles.length ? ` (${preview.affected.roles.map((r) => r.name).join(", ")})` : ""}: ${preview.affected.users} users, ${preview.affected.teams} teams and ${preview.affected.serviceAccounts} service accounts.`}
                </p>
                {preview.warnings.map((warning) => (
                  <p key={warning} className="text-muted-foreground">
                    {warning}
                  </p>
                ))}
                <Problems title="This can't be saved yet" items={preview.problems} />
              </CardContent>
            </Card>
          ) : null}
          <Problems title="This couldn't be saved" items={problems} />
          {detail ? (
            <section aria-labelledby="history" className="flex flex-col gap-2">
              <h3 id="history" className="text-sm font-medium">
                Version history
              </h3>
              <ul className="flex flex-col divide-y rounded-md border text-sm">
                {[...detail.versions].reverse().map((version) => (
                  <li key={version.version} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span>{`Version ${version.version}${version.rolledBackFrom ? ` (rolled back to ${version.rolledBackFrom})` : ""}, ${version.author ?? "core-platform"}, ${new Date(version.createdAt).toLocaleString()}`}</span>
                    {canEdit && version.version !== detail.currentVersion ? (
                      <Button size="sm" variant="ghost" onClick={() => rollback(version.version)} disabled={busy}>
                        {`Roll back to version ${version.version}`}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
        {canEdit ? (
          <SheetFooter className="flex-row justify-end gap-2">
            <Button variant="outline" onClick={review} disabled={busy}>
              Review changes
            </Button>
            <Button onClick={save} disabled={busy || !preview || preview.problems.length > 0}>
              Save
            </Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export function PermissionSetsScreen(props: ScreenProps = {}) {
  const api = useApi(props.apiBase);
  const { can } = useAccess();
  const [kind, setKind] = useState<"role" | "guardrail">("role");
  const sets = useLoad(
    () => api<{ items: SetSummary[] }>(`/permission-sets?kind=${kind}`).then((page) => page.items),
    [kind],
  );
  const definition = useLoad(() => api<Definition>("/definition"), []);
  const directory = useLoad(() => api<Directory>("/directory"), []);
  const roles = useLoad(() => api<{ items: Role[] }>("/roles").then((page) => page.items), []);
  const [editing, setEditing] = useState<{ id: string | null } | null>(
    props.initial?.permissionSetId ? { id: props.initial.permissionSetId } : null,
  );
  const detail = useLoad(
    () => (editing?.id ? api<SetDetail>(`/permission-sets/${editing.id}`) : Promise.resolve(null)),
    [editing?.id],
  );

  const columns = useMemo<DataTableColumn<SetSummary>[]>(
    () => [
      { id: "name", header: "Name", accessor: (set) => set.name, sortable: true },
      {
        id: "kind",
        header: "Kind",
        accessor: (set) => (set.builtIn ? "Built-in" : "Custom"),
        cell: (set) => (
          <Badge variant={set.builtIn ? "secondary" : "default"}>{set.builtIn ? "Built-in" : "Custom"}</Badge>
        ),
      },
      { id: "version", header: "Version", accessor: (set) => set.currentVersion },
      { id: "roles", header: "Roles", accessor: (set) => set.roles },
      {
        id: "updatedAt",
        header: "Updated",
        accessor: (set) => new Date(set.updatedAt).toLocaleDateString(),
        sortable: true,
      },
    ],
    [],
  );

  const ready = definition.data && directory.data && roles.data;
  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Permissions</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Permission sets that roles include, and guardrails that deny across the org.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {can("platform:policy:manage") ? (
            <Button size="sm" onClick={() => setEditing({ id: null })} disabled={!ready}>
              <PlusIcon data-icon="inline-start" />
              {kind === "guardrail" ? "New guardrail" : "New permission set"}
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Tabs value={kind} onValueChange={(value) => setKind(value as "role" | "guardrail")}>
          <TabsList>
            <TabsTrigger value="role">Permission sets</TabsTrigger>
            <TabsTrigger value="guardrail">Guardrails</TabsTrigger>
          </TabsList>
          {(["role", "guardrail"] as const).map((tab) => (
            <TabsContent key={tab} value={tab}>
              <DataTable
                caption={kind === "guardrail" ? "Guardrails" : "Permission sets"}
                columns={columns}
                getRowId={(set) => set.id}
                rows={sets.data ?? []}
                emptyMessage={kind === "guardrail" ? "No guardrails yet." : "No permission sets match this view."}
                rowActions={(set) => (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditing({ id: set.id })}
                    aria-label={`Open ${set.name}`}
                  >
                    Open
                  </Button>
                )}
                {...(sets.status === "loading" ? { status: "loading" as const } : {})}
                {...(sets.status === "error"
                  ? {
                      status: "error" as const,
                      errorMessage: "Permission sets couldn't be loaded.",
                      onRetry: sets.reload,
                    }
                  : {})}
              />
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
      {editing && ready ? (
        editing.id && detail.status === "loading" ? (
          <Loading label="Loading the permission set" />
        ) : editing.id && detail.status === "error" ? (
          <LoadError message={detail.error ?? ""} onRetry={detail.reload} />
        ) : (
          <Editor
            key={`${editing.id ?? "new"}:${detail.data?.currentVersion ?? 0}`}
            kind={detail.data?.kind ?? kind}
            detail={editing.id ? (detail.data ?? null) : null}
            definition={definition.data as Definition}
            directory={directory.data as Directory}
            roles={roles.data as Role[]}
            api={api}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              sets.reload();
            }}
          />
        )
      ) : null}
    </Card>
  );
}
