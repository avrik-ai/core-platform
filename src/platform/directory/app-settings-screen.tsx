"use client";

import { type ComponentType, type FormEvent, useEffect, useState } from "react";

/**
 * An App's settings page (005 US2 and US5; FR-011, FR-012, FR-017 to FR-019a): General, Members, Modules, and one tab
 * per enabled module with settings. Follows the template's account settings layout: a card with tabs and forms.
 * Controls follow the page's capability map for this App; the server checks every change again.
 */
import { MoreHorizontalIcon, UserPlusIcon } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "../../ui/index";
import { useAccess } from "../authz/access-provider";
import { useLoad } from "../authz/api";
import {
  allPages,
  DirectoryError,
  type DirectoryScreenProps,
  type FieldProblem,
  messagesOf,
  query,
  useDirectoryApi,
} from "./api";
import type { AppRow } from "./apps-screen";
import { ListCapNote } from "./list-cap-note";
import { InviteDialog } from "./members-screen";
import { LoadError, Loading, Nothing, PersonCell, Problems, type RoleOption } from "./parts";
import { settingsFields } from "./settings-fields";

export type ModuleSettingsTabProps = {
  values: Record<string, unknown>;
  canEdit: boolean;
  save(next: Record<string, unknown>): Promise<{ ok: true } | { ok: false; fields: FieldProblem[] }>;
};

export type AppSettingsScreenProps = DirectoryScreenProps & {
  appId: string;
  initialTab?: string;
  /** A product's own settings tab for a module, used instead of the generic form. Saving still goes to the server. */
  moduleTabs?: Record<string, ComponentType<ModuleSettingsTabProps>>;
  /** Feature 009: paid modules that are read-only until their license is renewed. Their tabs open with saving off. */
  readOnlyModules?: string[];
};

type AppMember = {
  principal: { type: "user" | "team" | "service_account"; id: string };
  name: string;
  email?: string;
  image: string | null;
  roles: { assignmentId: string; roleId: string; name: string; scope: "app" | "org" }[];
};
type ModuleState = {
  moduleId: string;
  label: string;
  description: string;
  entitled: boolean;
  enabled: boolean;
  available: boolean;
  hasSettings: boolean;
};
type Settings = { label: string; jsonSchema: unknown; values: Record<string, unknown>; base: string; canEdit: boolean };

const TYPE_LABELS = { user: "Person", team: "Team", service_account: "Service account" } as const;

function GeneralTab(props: { app: AppRow; apiBase?: string; onSaved: (app: AppRow) => void; onRemoved: () => void }) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const editable = can("platform:app:manage");
  const [name, setName] = useState(props.app.name);
  const [slug, setSlug] = useState(props.app.slug);
  const [description, setDescription] = useState(props.app.description ?? "");
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmName, setConfirmName] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    setSaved(false);
    try {
      const app = await api<AppRow>(`/apps/${props.app.id}`, {
        method: "PATCH",
        json: { name, slug, description: description.trim() || null, base: props.app.base },
      });
      props.onSaved(app);
      setSaved(true);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function remove() {
    try {
      await api(`/apps/${props.app.id}${query({ confirm: confirmName, base: props.app.base })}`, { method: "DELETE" });
      props.onRemoved();
    } catch (error) {
      setRemoving(false);
      setProblems(messagesOf(error));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={save} className="flex max-w-xl flex-col gap-4">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="general-name">Name</FieldLabel>
            <Input
              id="general-name"
              required
              maxLength={200}
              disabled={!editable}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="general-slug">Address</FieldLabel>
            <Input
              id="general-slug"
              required
              maxLength={63}
              disabled={!editable}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
            <FieldDescription>Links using the old address stop working when it changes.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="general-description">Description</FieldLabel>
            <Textarea
              id="general-description"
              rows={3}
              maxLength={1000}
              disabled={!editable}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </FieldGroup>
        <Problems title="The changes weren't saved" items={problems} />
        {saved ? (
          <p className="text-muted-foreground text-sm" role="status">
            Saved.
          </p>
        ) : null}
        {editable ? (
          <div>
            <Button type="submit">Save changes</Button>
          </div>
        ) : null}
      </form>
      {editable ? (
        <section className="border-destructive/40 flex max-w-xl flex-col gap-2 rounded-md border p-4">
          <h3 className="font-medium">Remove this App</h3>
          <p className="text-muted-foreground text-sm">
            Everything in it stops being reachable for everyone. Its data is kept.
          </p>
          <div>
            <Button variant="destructive" size="sm" onClick={() => setRemoving(true)}>
              Remove App
            </Button>
          </div>
        </section>
      ) : null}
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {props.app.name}?</AlertDialogTitle>
            <AlertDialogDescription>Type the App's name to confirm.</AlertDialogDescription>
          </AlertDialogHeader>
          <Input aria-label="App name" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={confirmName.trim() !== props.app.name}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AddPeopleDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBase?: string;
  appId: string;
  roles: RoleOption[];
  onDone: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<
    {
      type: "user" | "team" | "service_account";
      id: string;
      name: string;
      email: string | null;
      image: string | null;
    }[]
  >([]);
  const [person, setPerson] = useState<string>("");
  const [roleId, setRoleId] = useState("");
  const [problems, setProblems] = useState<string[]>([]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setFound([]);
      return;
    }
    const timer = setTimeout(() => {
      void api<{ items: typeof found }>(`/apps/${props.appId}/people${query({ q })}`).then(
        (body) => setFound(body.items),
        () => setFound([]),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [q, api, props.appId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    try {
      await api("/authz/assignments", {
        json: {
          roleId,
          principal: { type: person.slice(0, person.indexOf(":")), id: person.slice(person.indexOf(":") + 1) },
          appId: props.appId,
        },
      });
      props.onDone();
      props.onOpenChange(false);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add to this App</DialogTitle>
          <DialogDescription>Give a person, team or service account in the org a role in this App.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="add-search">Find a person, team or service account</FieldLabel>
              <Input id="add-search" placeholder="Name or email" value={q} onChange={(e) => setQ(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="add-person">Who</FieldLabel>
              <NativeSelect id="add-person" required value={person} onChange={(e) => setPerson(e.target.value)}>
                <NativeSelectOption value="">{found.length ? "Choose…" : "Search first"}</NativeSelectOption>
                {found.map((row) => (
                  <NativeSelectOption key={`${row.type}:${row.id}`} value={`${row.type}:${row.id}`}>
                    {row.email ? `${row.name} (${row.email})` : `${TYPE_LABELS[row.type]}: ${row.name}`}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="add-role">Role</FieldLabel>
              <NativeSelect id="add-role" required value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                <NativeSelectOption value="">Choose…</NativeSelectOption>
                {props.roles.map((role) => (
                  <NativeSelectOption key={role.id} value={role.id}>
                    {role.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </FieldGroup>
          <Problems title="They weren't added" items={problems} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!person || !roleId}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MembersTab(props: { app: AppRow; apiBase?: string }) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const manage = can("platform:member:manage") && can("platform:role:assign");
  const members = useLoad(
    () => allPages<{ items: AppMember[]; next: string | null }>(api, `/apps/${props.app.id}/members`),
    [props.app.id],
  );
  const roles = useLoad(
    () =>
      manage
        ? api<{ items: RoleOption[] }>(`/apps/${props.app.id}/roles`).then((body) => body.items)
        : Promise.resolve([] as RoleOption[]),
    [props.app.id],
  );
  const [adding, setAdding] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  async function unassign(assignmentId: string) {
    setProblems([]);
    try {
      await api(`/authz/assignments/${assignmentId}`, { method: "DELETE" });
      members.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  const columns: DataTableColumn<AppMember>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (row) => row.name,
      cell: (row) => <PersonCell name={row.name} email={row.email ?? null} image={row.image} />,
      hideable: false,
    },
    { id: "type", header: "Kind", accessor: (row) => TYPE_LABELS[row.principal.type] },
    {
      id: "roles",
      header: "Roles",
      accessor: (row) => row.roles.length,
      cell: (row) => (
        <span className="flex flex-wrap gap-1">
          {row.roles.map((role) => (
            <Badge key={role.assignmentId} variant={role.scope === "app" ? "secondary" : "outline"}>
              {role.name}
              {role.scope === "org" ? " · whole org" : ""}
            </Badge>
          ))}
        </span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      {manage ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setAdding(true)} disabled={roles.status !== "ready"}>
            <UserPlusIcon data-icon="inline-start" />
            Add to this App
          </Button>
          <Button size="sm" variant="outline" onClick={() => setInviting(true)} disabled={roles.status !== "ready"}>
            Invite by email
          </Button>
        </div>
      ) : null}
      <Problems title="That couldn't be done" items={problems} />
      {members.status === "loading" && !members.data ? <Loading label="Loading members" /> : null}
      {members.status === "error" ? <LoadError message={members.error ?? ""} onRetry={members.reload} /> : null}
      <ListCapNote truncated={members.data?.truncated} what="members" />
      {members.data ? (
        <DataTable
          caption="App members"
          columns={columns}
          getRowId={(row) => `${row.principal.type}:${row.principal.id}`}
          rows={members.data.items}
          emptyMessage="No one has a role in this App yet."
          {...(manage
            ? {
                rowActions: (row: AppMember) =>
                  row.roles.some((role) => role.scope === "app") ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${row.name}`}>
                          <MoreHorizontalIcon />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          {row.roles
                            .filter((role) => role.scope === "app")
                            .map((role) => (
                              <DropdownMenuItem
                                key={role.assignmentId}
                                variant="destructive"
                                onSelect={() => void unassign(role.assignmentId)}
                              >
                                Remove {role.name}
                              </DropdownMenuItem>
                            ))}
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null,
              }
            : {})}
        />
      ) : null}
      <p className="text-muted-foreground text-xs">
        Roles for the whole org also apply here; change them on the org's screens.
      </p>
      {adding ? (
        <AddPeopleDialog
          open={adding}
          onOpenChange={setAdding}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
          appId={props.app.id}
          roles={roles.data ?? []}
          onDone={members.reload}
        />
      ) : null}
      {inviting ? (
        <InviteDialog
          open={inviting}
          onOpenChange={setInviting}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
          roles={roles.data ?? []}
          apps={[{ id: props.app.id, name: props.app.name }]}
          appId={props.app.id}
          onDone={members.reload}
        />
      ) : null}
    </div>
  );
}

function ModulesTab(props: { modules: ModuleState[]; apiBase?: string; appId: string; onChanged: () => void }) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const [problems, setProblems] = useState<string[]>([]);

  async function toggle(module: ModuleState, enabled: boolean) {
    setProblems([]);
    try {
      await api(`/apps/${props.appId}/modules/${module.moduleId}`, { method: "PUT", json: { enabled } });
      props.onChanged();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  if (props.modules.length === 0) {
    return <Nothing title="No modules">This console doesn't provide any modules to turn on.</Nothing>;
  }
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <Problems title="That couldn't be changed" items={problems} />
      {props.modules.map((module) => (
        <div key={module.moduleId} className="flex items-start justify-between gap-4 rounded-md border p-3">
          <div className="flex flex-col gap-0.5">
            <span className="font-medium">{module.label}</span>
            <span className="text-muted-foreground text-sm">
              {!module.available
                ? module.description
                : module.entitled
                  ? module.description
                  : "Your org isn't licensed for this module."}
            </span>
          </div>
          <Switch
            aria-label={`${module.label} on in this App`}
            checked={module.enabled}
            disabled={!can("platform:app:manage") || (!module.enabled && (!module.entitled || !module.available))}
            onCheckedChange={(checked) => void toggle(module, checked)}
          />
        </div>
      ))}
    </div>
  );
}

function GenericSettingsForm(props: ModuleSettingsTabProps & { jsonSchema: unknown }) {
  const { fields, unsupported } = settingsFields(props.jsonSchema);
  const [values, setValues] = useState<Record<string, unknown>>(props.values);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    const result = await props.save(values);
    if (result.ok) {
      setErrors({});
      setSaved(true);
    } else {
      setErrors(Object.fromEntries(result.fields.map((field) => [field.path, field.message])));
    }
  }

  const set = (key: string, value: unknown) => setValues((current) => ({ ...current, [key]: value }));
  return (
    <form onSubmit={submit} noValidate className="flex max-w-xl flex-col gap-4">
      <FieldGroup>
        {fields.map((field) => {
          const id = `setting-${field.key}`;
          const value = values[field.key];
          const error = errors[field.key];
          return (
            <Field key={field.key} data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor={id}>{field.label}</FieldLabel>
              {field.kind === "boolean" ? (
                <Switch
                  id={id}
                  checked={value === true}
                  disabled={!props.canEdit}
                  onCheckedChange={(checked) => set(field.key, checked)}
                />
              ) : field.kind === "select" ? (
                <NativeSelect
                  id={id}
                  value={String(value ?? "")}
                  disabled={!props.canEdit}
                  onChange={(e) => set(field.key, e.target.value)}
                >
                  {field.required ? null : <NativeSelectOption value="">Not set</NativeSelectOption>}
                  {field.options.map((option) => (
                    <NativeSelectOption key={option} value={option}>
                      {option}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : field.kind === "number" ? (
                <Input
                  id={id}
                  type="number"
                  step={field.step}
                  {...(field.min !== undefined ? { min: field.min } : {})}
                  {...(field.max !== undefined ? { max: field.max } : {})}
                  disabled={!props.canEdit}
                  aria-invalid={error ? true : undefined}
                  value={value === undefined || value === null ? "" : String(value)}
                  onChange={(e) => set(field.key, e.target.value === "" ? undefined : Number(e.target.value))}
                />
              ) : field.kind === "list" ? (
                <Textarea
                  id={id}
                  rows={2}
                  disabled={!props.canEdit}
                  value={Array.isArray(value) ? value.join("\n") : ""}
                  onChange={(e) =>
                    set(
                      field.key,
                      e.target.value
                        .split("\n")
                        .map((line) => line.trim())
                        .filter(Boolean),
                    )
                  }
                />
              ) : (
                <Input
                  id={id}
                  disabled={!props.canEdit}
                  aria-invalid={error ? true : undefined}
                  value={typeof value === "string" ? value : ""}
                  onChange={(e) =>
                    set(field.key, e.target.value === "" && !field.required ? undefined : e.target.value)
                  }
                />
              )}
              {error ? <p className="text-destructive text-sm">{error}</p> : null}
            </Field>
          );
        })}
      </FieldGroup>
      {unsupported.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          Some settings ({unsupported.join(", ")}) can't be shown here; the module needs its own settings tab for them.
        </p>
      ) : null}
      {saved ? (
        <p className="text-muted-foreground text-sm" role="status">
          Saved.
        </p>
      ) : null}
      {props.canEdit ? (
        <div>
          <Button type="submit">Save settings</Button>
        </div>
      ) : null}
    </form>
  );
}

function ModuleTab(props: {
  appId: string;
  moduleId: string;
  apiBase?: string;
  custom?: ComponentType<ModuleSettingsTabProps>;
  readOnly?: boolean;
}) {
  const api = useDirectoryApi(props.apiBase);
  const settings = useLoad(
    () => api<Settings>(`/apps/${props.appId}/modules/${props.moduleId}/settings`),
    [props.moduleId],
  );
  const [base, setBase] = useState<string | null>(null);
  if (settings.status === "loading" && !settings.data) return <Loading label="Loading settings" />;
  if (settings.status === "error" || !settings.data)
    return <LoadError message={settings.error ?? ""} onRetry={settings.reload} />;
  const data = settings.data;
  const save: ModuleSettingsTabProps["save"] = async (next) => {
    try {
      const result = await api<{ base: string }>(`/apps/${props.appId}/modules/${props.moduleId}/settings`, {
        method: "PUT",
        json: { settings: next, base: base ?? data.base },
      });
      setBase(result.base);
      return { ok: true };
    } catch (error) {
      if (error instanceof DirectoryError && error.body.fields) return { ok: false, fields: error.body.fields };
      return { ok: false, fields: [{ path: "", message: messagesOf(error)[0] ?? "Not saved." }] };
    }
  };
  const Custom = props.custom;
  // A read-only module's settings can't be saved (feature 009, FR-016); the server refuses too.
  const canEdit = data.canEdit && !props.readOnly;
  return (
    <>
      {props.readOnly ? (
        <p className="text-muted-foreground mb-3 text-sm" data-testid="read-only-settings">
          This module is read-only until its license is renewed, so its settings can't be changed.
        </p>
      ) : null}
      {Custom ? (
        <Custom values={data.values} canEdit={canEdit} save={save} />
      ) : (
        <GenericSettingsForm values={data.values} canEdit={canEdit} save={save} jsonSchema={data.jsonSchema} />
      )}
    </>
  );
}

export function AppSettingsScreen(props: AppSettingsScreenProps) {
  const api = useDirectoryApi(props.apiBase);
  const app = useLoad(() => api<AppRow>(`/apps/${props.appId}`), [props.appId]);
  const modules = useLoad(
    () => api<{ items: ModuleState[] }>(`/apps/${props.appId}/modules`).then((body) => body.items),
    [props.appId],
  );
  const [current, setCurrent] = useState<AppRow | null>(null);
  const [tab, setTab] = useState(props.initialTab ?? "general");
  const shown = current ?? app.data ?? null;

  if (app.status === "loading" && !app.data) return <Loading label="Loading the App" />;
  if (app.status === "error" || !shown) return <LoadError message={app.error ?? ""} onRetry={app.reload} />;
  const tabs = (modules.data ?? []).filter((module) => module.enabled && module.hasSettings && module.available);

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">{shown.name}</CardTitle>
        <CardDescription className="leading-snug">{shown.description ?? "App settings"}</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="members">Members</TabsTrigger>
            <TabsTrigger value="modules">Modules</TabsTrigger>
            {tabs.map((module) => (
              <TabsTrigger key={module.moduleId} value={`module:${module.moduleId}`}>
                {module.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="general" className="pt-4">
            <GeneralTab
              app={shown}
              {...(props.apiBase ? { apiBase: props.apiBase } : {})}
              onSaved={setCurrent}
              onRemoved={() => window.location.assign(props.paths?.apps ?? "/")}
            />
          </TabsContent>
          <TabsContent value="members" className="pt-4">
            <MembersTab app={shown} {...(props.apiBase ? { apiBase: props.apiBase } : {})} />
          </TabsContent>
          <TabsContent value="modules" className="pt-4">
            {modules.status === "error" ? (
              <LoadError message={modules.error ?? ""} onRetry={modules.reload} />
            ) : (
              <ModulesTab
                modules={modules.data ?? []}
                appId={shown.id}
                {...(props.apiBase ? { apiBase: props.apiBase } : {})}
                onChanged={() => {
                  modules.reload();
                  app.reload();
                  setCurrent(null);
                }}
              />
            )}
            {modules.data && tabs.length === 0 && modules.data.every((module) => !module.enabled) ? (
              <p className="text-muted-foreground mt-3 text-sm">Turn a module on to configure it here.</p>
            ) : null}
          </TabsContent>
          {tabs.map((module) => (
            <TabsContent key={module.moduleId} value={`module:${module.moduleId}`} className="pt-4">
              <ModuleTab
                appId={shown.id}
                moduleId={module.moduleId}
                {...(props.apiBase ? { apiBase: props.apiBase } : {})}
                {...(props.moduleTabs?.[module.moduleId] ? { custom: props.moduleTabs[module.moduleId] } : {})}
                readOnly={props.readOnlyModules?.includes(module.moduleId) ?? false}
              />
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}
