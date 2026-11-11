"use client";

import { useState } from "react";

/**
 * The Roles screen (004 FR-037, contracts/screens-cli-go.md): built-in and custom roles, their permission sets and
 * assignments. Modeled on the playground's users screen: a data table with a toolbar, row actions and a detail
 * sheet. Controls follow the page's capability map; every change is checked again on the server.
 */
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";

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
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../ui/index";
import { useAccess } from "./access-provider";
import { type Directory, PRINCIPAL_LABELS, type PrincipalRef, type ScreenProps, useApi, useLoad } from "./api";
import { LoadError, Loading, Nothing, PrincipalPicker, Problems, ScopePicker } from "./parts";

type Role = {
  id: string;
  name: string;
  description: string | null;
  scope: "org" | "app" | "app_only";
  builtIn: boolean;
  moduleId: string | null;
  permissionSets: { id: string; name: string }[];
  assignments: number;
};
type Assignment = {
  id: string;
  role: { id: string; name: string };
  principal: PrincipalRef & { label: string };
  app: { id: string; name: string } | null;
};
type SetSummary = { id: string; name: string; kind: "role" | "guardrail"; builtIn: boolean };

const SCOPES: Record<Role["scope"], string> = { org: "Whole org", app: "Whole org or one App", app_only: "One App" };

function messageOf(error: unknown): string[] {
  // The authorization client's errors, or the directory client's when another screen reuses the dialog.
  const body = (error as { body?: { missing?: unknown[]; problems?: string[] } } | null)?.body;
  if (error instanceof Error && body) {
    if (body.missing?.length) return [`${error.message}`];
    return body.problems?.length ? body.problems : [error.message];
  }
  return [error instanceof Error ? error.message : String(error)];
}

type AssignableRole = { id: string; name: string; scope: "org" | "app" | "app_only" };

/**
 * The assignment dialog: one role for one principal, for the whole org or one App. Either the role or the principal is
 * fixed (a role's sheet, or a service account's Roles tab, feature 008), and `appId` fixes where it applies.
 */
export function AssignRoleDialog(props: {
  title: string;
  description: string;
  /** The role, fixed; otherwise one of `roles` is chosen. */
  role?: AssignableRole;
  roles?: AssignableRole[];
  /** The principal, fixed; otherwise one from `directory` is chosen. */
  principal?: PrincipalRef;
  directory?: Directory;
  apps: { id: string; name: string }[];
  /** Fixes where the role applies, such as an App service account's App. */
  appId?: string;
  assign: (input: { roleId: string; principal: PrincipalRef; appId: string | null }) => Promise<unknown>;
  onDone: () => void;
  onClose: () => void;
}) {
  const [roleId, setRoleId] = useState(props.role?.id ?? "");
  const [principal, setPrincipal] = useState<PrincipalRef | null>(props.principal ?? null);
  const [appId, setAppId] = useState<string | null>(props.appId ?? null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const choices = (props.roles ?? []).filter((option) => !props.appId || option.scope !== "org");
  const role = props.role ?? choices.find((option) => option.id === roleId);
  const apps = props.appId ? props.apps.filter((app) => app.id === props.appId) : props.apps;
  async function submit() {
    if (!role || !principal) return;
    setSaving(true);
    setProblems([]);
    try {
      await props.assign({ roleId: role.id, principal, appId });
      props.onDone();
    } catch (error) {
      setProblems(messageOf(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          {props.role ? null : (
            <Field>
              <FieldLabel htmlFor="assign-role">Role</FieldLabel>
              <NativeSelect
                id="assign-role"
                value={roleId}
                onChange={(event) => {
                  setRoleId(event.target.value);
                  const next = choices.find((option) => option.id === event.target.value);
                  if (!props.appId && next?.scope === "org") setAppId(null);
                  if (!props.appId && next?.scope === "app_only" && !appId) setAppId(apps[0]?.id ?? null);
                }}
              >
                <NativeSelectOption value="">Choose…</NativeSelectOption>
                {choices.map((option) => (
                  <NativeSelectOption key={option.id} value={option.id}>
                    {option.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
          {props.principal || !props.directory ? null : (
            <PrincipalPicker
              id="assign-principal"
              directory={props.directory}
              value={principal}
              onChange={setPrincipal}
              label="Who"
            />
          )}
          {props.appId ? (
            <Field>
              <FieldLabel htmlFor="assign-scope">Where</FieldLabel>
              <Input id="assign-scope" readOnly value={`App ${apps[0]?.name ?? ""}`} />
            </Field>
          ) : (
            <ScopePicker
              id="assign-scope"
              apps={apps}
              value={appId}
              onChange={setAppId}
              allowOrg={role?.scope !== "app_only"}
            />
          )}
        </FieldGroup>
        <Problems title="This assignment couldn't be made" items={problems} />
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            disabled={
              !role ||
              !principal ||
              saving ||
              (role.scope === "app_only" && !appId) ||
              (role.scope === "org" && Boolean(appId))
            }
          >
            Assign
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RoleSheet(props: {
  role: Role;
  directory: Directory;
  api: ReturnType<typeof useApi>;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { can } = useAccess();
  const { role } = props;
  const assignments = useLoad(
    () => props.api<{ items: Assignment[] }>(`/assignments?role=${role.id}&limit=100`),
    [role.id],
  );
  const [assigning, setAssigning] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  async function unassign(id: string) {
    setProblems([]);
    try {
      await props.api(`/assignments/${id}`, { method: "DELETE" });
      assignments.reload();
      props.onChanged();
    } catch (error) {
      setProblems(messageOf(error));
    }
  }
  return (
    <Sheet open onOpenChange={(open) => !open && props.onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{role.name}</SheetTitle>
          <SheetDescription>
            {role.description ?? (role.builtIn ? "A built-in role." : "A custom role.")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-6">
          <section aria-labelledby="role-sets" className="flex flex-col gap-2">
            <h3 id="role-sets" className="text-sm font-medium">
              Permission sets
            </h3>
            <ul className="flex flex-wrap gap-2">
              {role.permissionSets.map((set) => (
                <li key={set.id}>
                  <Badge variant="secondary">{set.name}</Badge>
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="role-assignments" className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 id="role-assignments" className="text-sm font-medium">
                Assignments
              </h3>
              {can("platform:role:assign") ? (
                <Button size="sm" onClick={() => setAssigning(true)}>
                  Assign
                </Button>
              ) : null}
            </div>
            <Problems title="That couldn't be done" items={problems} />
            {assignments.status === "loading" ? <Loading label="Loading assignments" /> : null}
            {assignments.status === "error" ? (
              <LoadError message={assignments.error ?? ""} onRetry={assignments.reload} />
            ) : null}
            {assignments.status === "ready" && assignments.data?.items.length === 0 ? (
              <Nothing title="No one has this role yet" />
            ) : null}
            {assignments.status === "ready" && assignments.data?.items.length ? (
              <ul className="flex flex-col divide-y rounded-md border" aria-label="Assignments">
                {assignments.data.items.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span>
                      <span className="font-medium">{item.principal.label}</span>{" "}
                      <span className="text-muted-foreground">{`${PRINCIPAL_LABELS[item.principal.type]}, ${item.app ? `App ${item.app.name}` : "whole org"}`}</span>
                    </span>
                    {can("platform:role:assign") ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => unassign(item.id)}
                        aria-label={`Remove ${role.name} from ${item.principal.label}`}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
        {assigning ? (
          <AssignRoleDialog
            title={`Assign ${role.name}`}
            description="Give this role to a user, team or service account, for the whole org or one App."
            role={role}
            directory={props.directory}
            apps={props.directory.apps}
            assign={(input) => props.api("/assignments", { json: input })}
            onClose={() => setAssigning(false)}
            onDone={() => {
              setAssigning(false);
              assignments.reload();
              props.onChanged();
            }}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function RoleForm(props: {
  title: string;
  sets: SetSummary[];
  initial?: Role;
  copyOf?: Role;
  api: ReturnType<typeof useApi>;
  onDone: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(props.copyOf ? `${props.copyOf.name} (copy)` : (props.initial?.name ?? ""));
  const [scope, setScope] = useState<"org" | "app">(props.initial?.scope === "org" ? "org" : "app");
  const [chosen, setChosen] = useState<string[]>(props.initial?.permissionSets.map((set) => set.id) ?? []);
  const [problems, setProblems] = useState<string[]>([]);
  async function submit() {
    setProblems([]);
    try {
      if (props.copyOf) await props.api(`/roles/${props.copyOf.id}/copy`, { json: { name } });
      else if (props.initial)
        await props.api(`/roles/${props.initial.id}`, { method: "PATCH", json: { name, permissionSetIds: chosen } });
      else await props.api("/roles", { json: { name, scope, permissionSetIds: chosen } });
      props.onDone();
    } catch (error) {
      setProblems(messageOf(error));
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>A role is a named group of permission sets.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="role-name">Name</FieldLabel>
            <Input id="role-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} />
          </Field>
          {!props.copyOf && !props.initial ? (
            <Field>
              <FieldLabel htmlFor="role-scope">Assignable for</FieldLabel>
              <NativeSelect
                id="role-scope"
                value={scope}
                onChange={(event) => setScope(event.target.value as "org" | "app")}
              >
                <NativeSelectOption value="app">The whole org or one App</NativeSelectOption>
                <NativeSelectOption value="org">The whole org only</NativeSelectOption>
              </NativeSelect>
            </Field>
          ) : null}
          {!props.copyOf ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Permission sets</legend>
              {props.sets
                .filter((set) => set.kind === "role")
                .map((set) => (
                  <div key={set.id} className="flex items-center gap-2">
                    <Checkbox
                      id={`set-${set.id}`}
                      checked={chosen.includes(set.id)}
                      onCheckedChange={(checked) =>
                        setChosen((list) => (checked ? [...list, set.id] : list.filter((id) => id !== set.id)))
                      }
                    />
                    <Label htmlFor={`set-${set.id}`}>{set.builtIn ? `${set.name} (built-in)` : set.name}</Label>
                  </div>
                ))}
            </fieldset>
          ) : null}
        </FieldGroup>
        <Problems title="The role couldn't be saved" items={problems} />
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!name.trim() || (!props.copyOf && chosen.length === 0)}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RolesScreen(props: ScreenProps = {}) {
  const api = useApi(props.apiBase);
  const { can } = useAccess();
  const roles = useLoad(() => api<{ items: Role[] }>("/roles").then((page) => page.items), []);
  const directory = useLoad(() => api<Directory>("/directory"), []);
  const sets = useLoad(
    () =>
      can("platform:policy:read")
        ? api<{ items: SetSummary[] }>("/permission-sets?kind=role").then((page) => page.items)
        : Promise.resolve([] as SetSummary[]),
    [],
  );
  const [open, setOpen] = useState<string | null>(props.initial?.roleId ?? null);
  const [form, setForm] = useState<{ mode: "create" | "edit" | "copy"; role?: Role } | null>(null);
  const [removing, setRemoving] = useState<Role | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const current = roles.data?.find((role) => role.id === open);

  async function remove(role: Role) {
    setProblems([]);
    try {
      await api(`/roles/${role.id}?confirm=${role.assignments}`, { method: "DELETE" });
      setRemoving(null);
      roles.reload();
    } catch (error) {
      setProblems(messageOf(error));
    }
  }

  const columns: DataTableColumn<Role>[] = [
    { id: "name", header: "Name", accessor: (role) => role.name, sortable: true },
    {
      id: "kind",
      header: "Kind",
      accessor: (role) => (role.builtIn ? "Built-in" : "Custom"),
      cell: (role) => (
        <Badge variant={role.builtIn ? "secondary" : "default"}>{role.builtIn ? "Built-in" : "Custom"}</Badge>
      ),
      filter: {
        options: [
          { label: "Built-in", value: "Built-in" },
          { label: "Custom", value: "Custom" },
        ],
      },
    },
    { id: "module", header: "Module", accessor: (role) => role.moduleId ?? "Custom" },
    { id: "scope", header: "Assignable for", accessor: (role) => SCOPES[role.scope] },
    { id: "assignments", header: "Assignments", accessor: (role) => role.assignments, sortable: true },
  ];

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Roles</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Built-in and custom roles, and who holds them where.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {can("platform:role:manage") ? (
            <Button size="sm" onClick={() => setForm({ mode: "create" })} disabled={sets.status !== "ready"}>
              <PlusIcon data-icon="inline-start" />
              New role
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Problems title="That couldn't be done" items={problems} />
        <DataTable
          caption="Roles"
          columns={columns}
          getRowId={(role) => role.id}
          rows={roles.data ?? []}
          emptyMessage="No roles match this view."
          rowActions={(role) => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${role.name}`}>
                  <MoreHorizontalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => setOpen(role.id)}>View</DropdownMenuItem>
                  {can("platform:role:manage") && role.scope !== "app_only" ? (
                    <DropdownMenuItem onSelect={() => setForm({ mode: "copy", role })}>Copy</DropdownMenuItem>
                  ) : null}
                  {can("platform:role:manage") && !role.builtIn ? (
                    <DropdownMenuItem onSelect={() => setForm({ mode: "edit", role })}>Edit</DropdownMenuItem>
                  ) : null}
                  {can("platform:role:manage") && !role.builtIn ? (
                    <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(role)}>
                      Remove
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {...(roles.status === "loading" ? { status: "loading" as const } : {})}
          {...(roles.status === "error"
            ? { status: "error" as const, errorMessage: "Roles couldn't be loaded.", onRetry: roles.reload }
            : {})}
        />
      </CardContent>
      {current && directory.data ? (
        <RoleSheet
          role={current}
          directory={directory.data}
          api={api}
          onChanged={roles.reload}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {form ? (
        <RoleForm
          title={
            form.mode === "create"
              ? "New role"
              : form.mode === "copy"
                ? `Copy ${form.role?.name}`
                : `Edit ${form.role?.name}`
          }
          sets={sets.data ?? []}
          {...(form.mode === "edit" && form.role ? { initial: form.role } : {})}
          {...(form.mode === "copy" && form.role ? { copyOf: form.role } : {})}
          api={api}
          onClose={() => setForm(null)}
          onDone={() => {
            setForm(null);
            roles.reload();
          }}
        />
      ) : null}
      {removing ? (
        <Dialog open onOpenChange={(value) => !value && setRemoving(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{`Remove ${removing.name}?`}</DialogTitle>
              <DialogDescription>
                {removing.assignments === 0
                  ? "No one holds this role."
                  : `${removing.assignments} ${removing.assignments === 1 ? "assignment" : "assignments"} will be removed with it.`}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => remove(removing)}>
                Remove role
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </Card>
  );
}
