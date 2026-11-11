"use client";

import { type FormEvent, useState } from "react";

/**
 * One service account (008 US1; FR-001 to FR-013): its keys, its roles and its details, in a sheet with three tabs.
 * Modeled on the template's users table detail sheet, as feature 006's account sheet is. Every change is checked on
 * the server, which answers not found for a service account the person may not manage.
 */
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DataTable,
  type DataTableColumn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { AssignRoleDialog } from "../authz/roles-screen";
import { useDirectoryApi } from "../directory/api";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import { ShowOnceSecret } from "../shared/show-once-secret";
import { CreateKeyDialog, RevokeKeyDialog, RotateKeyDialog } from "./key-dialogs";
import { AccountStatusBadge, isStale, KeyStatusBadge, refusalOf } from "./parts";
import {
  type AppOption,
  belongsTo,
  type CreatedKey,
  formatDay,
  formatTime,
  isLive,
  type ServiceAccount,
  type ServiceAccountDetails,
  type ServiceAccountKey,
} from "./types";

export type SheetTab = "keys" | "roles" | "details";

type RoleChoice = { id: string; name: string; scope: "org" | "app" | "app_only" };

function KeysTab(props: {
  account: ServiceAccountDetails;
  apps: AppOption[];
  apiBase?: string | undefined;
  onChanged: () => void;
  /** The key just created or rotated, kept by the sheet so switching tabs doesn't lose it. */
  shown: CreatedKey | null;
  onShown: (created: CreatedKey) => void;
}) {
  const { account, shown } = props;
  const setShown = props.onShown;
  const [creating, setCreating] = useState(false);
  const [rotating, setRotating] = useState<ServiceAccountKey | null>(null);
  const [revoking, setRevoking] = useState<ServiceAccountKey | null>(null);

  const columns: DataTableColumn<ServiceAccountKey>[] = [
    { id: "name", header: "Name", accessor: (key) => key.name, hideable: false },
    {
      id: "prefix",
      header: "Starts with",
      accessor: (key) => key.prefix,
      cell: (key) => <code className="font-mono text-xs">{key.prefix}</code>,
    },
    { id: "reach", header: "Can reach", accessor: (key) => (key.appId ? `App ${key.appName ?? ""}` : "Whole org") },
    {
      id: "status",
      header: "Status",
      accessor: (key) => key.status,
      cell: (key) => (
        <span className="flex flex-col items-start gap-0.5">
          <KeyStatusBadge status={key.status} />
          {key.overlapEndsAt ? (
            <span className="text-muted-foreground text-xs">Until {formatTime(key.overlapEndsAt)}</span>
          ) : null}
        </span>
      ),
    },
    {
      id: "created",
      header: "Created",
      accessor: (key) => key.createdAt,
      cell: (key) => (
        <span className="flex flex-col gap-0.5">
          <span className="tabular-nums">{formatDay(key.createdAt)}</span>
          {key.createdBy ? <span className="text-muted-foreground text-xs">by {key.createdBy}</span> : null}
        </span>
      ),
    },
    {
      id: "expires",
      header: "Expires",
      accessor: (key) => key.expiresAt ?? "",
      cell: (key) => <span className="tabular-nums">{formatDay(key.expiresAt, "No expiry")}</span>,
    },
    {
      id: "used",
      header: "Last used (approximate)",
      accessor: (key) => key.lastUsedAt ?? "",
      cell: (key) => <span className="tabular-nums">{formatTime(key.lastUsedAt)}</span>,
    },
    {
      id: "refused",
      header: "Refused in last 24 h",
      accessor: (key) => key.refusedLast24h,
      numeric: true,
      cell: (key) =>
        key.refusedLast24h > 0 ? (
          <span className="flex flex-col items-end gap-0.5">
            <span className="text-destructive font-medium">{key.refusedLast24h}</span>
            {key.lastRefusedHour ? (
              <span className="text-muted-foreground text-xs">last {formatTime(key.lastRefusedHour)}</span>
            ) : null}
          </span>
        ) : (
          "0"
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      {shown ? (
        <ShowOnceSecret
          secret={shown.key}
          label="the key"
          title={`Copy the key ${shown.summary.name} now`}
          testId="new-key"
          secretTestId="new-key-secret"
        >
          <span className="text-xs">
            Send it as <code className="font-mono">Authorization: Bearer</code> to this org's APIs.
          </span>
        </ShowOnceSecret>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          {account.usableKeys} of at most 10 keys work now. Revoked and expired keys stay listed.
        </p>
        <Button size="sm" onClick={() => setCreating(true)} disabled={account.status !== "active"}>
          <PlusIcon data-icon="inline-start" />
          Create key
        </Button>
      </div>
      {account.status !== "active" ? (
        <p className="text-muted-foreground text-sm">Enable this service account to create or rotate its keys.</p>
      ) : null}
      {account.keys.length === 0 ? (
        <Nothing title="No keys yet">Create a key for the agent, integration or pipeline to use.</Nothing>
      ) : (
        <DataTable
          caption={`Keys of ${account.name}`}
          columns={columns}
          getRowId={(key) => key.id}
          rows={account.keys}
          hideSearch
          pageSizes={[100]}
          rowActions={(key) =>
            isLive(key) ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${key.name}`}>
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    {key.status === "active" || key.status === "expiring" ? (
                      <DropdownMenuItem disabled={account.status !== "active"} onSelect={() => setRotating(key)}>
                        Rotate
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem variant="destructive" onSelect={() => setRevoking(key)}>
                      Revoke
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null
          }
        />
      )}
      {creating ? (
        <CreateKeyDialog
          account={account}
          apps={props.apps}
          apiBase={props.apiBase}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            setShown(created);
            props.onChanged();
          }}
        />
      ) : null}
      {rotating ? (
        <RotateKeyDialog
          account={account}
          keyRow={rotating}
          apiBase={props.apiBase}
          onClose={() => setRotating(null)}
          onRotated={(created) => {
            setRotating(null);
            setShown(created);
            props.onChanged();
          }}
        />
      ) : null}
      {revoking ? (
        <RevokeKeyDialog
          account={account}
          keyRow={revoking}
          apiBase={props.apiBase}
          onClose={() => setRevoking(null)}
          onRevoked={() => {
            setRevoking(null);
            props.onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function RolesTab(props: {
  account: ServiceAccountDetails;
  apps: AppOption[];
  apiBase?: string | undefined;
  onChanged: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const { account } = props;
  const [assigning, setAssigning] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  // An App's service account gets roles only in its App, so only the roles assignable there are offered (FR-001a).
  const roles = useLoad(
    () =>
      account.appId
        ? api<{ items: RoleChoice[] }>(`/apps/${account.appId}/roles`).then((body) => body.items)
        : api<{ items: RoleChoice[] }>("/authz/roles").then((body) => body.items),
    [account.appId],
  );
  const apps = account.appId ? [{ id: account.appId, name: account.appName ?? "" }] : props.apps;

  async function unassign(id: string) {
    setProblems([]);
    try {
      await api(`/authz/assignments/${id}`, { method: "DELETE" });
      props.onChanged();
    } catch (error) {
      setProblems(refusalOf(error));
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          {account.appId
            ? `Its keys can do what these roles allow in App ${account.appName ?? ""}.`
            : "Its keys can do what these roles allow."}
        </p>
        <Button size="sm" onClick={() => setAssigning(true)} disabled={roles.status !== "ready"}>
          <PlusIcon data-icon="inline-start" />
          Give a role
        </Button>
      </div>
      {roles.status === "error" ? <LoadError message={roles.error ?? ""} onRetry={roles.reload} /> : null}
      <Problems title="That couldn't be done" items={problems} />
      {account.assignments.length === 0 ? (
        <Nothing title="No roles yet">Without a role, its keys can sign in but can't do anything.</Nothing>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border" aria-label={`Roles of ${account.name}`}>
          {account.assignments.map((assignment) => (
            <li key={assignment.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <span>
                <span className="font-medium">{assignment.roleName}</span>{" "}
                <span className="text-muted-foreground">
                  {assignment.appId ? `App ${assignment.appName ?? ""}` : "Whole org"}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void unassign(assignment.id)}
                aria-label={`Remove ${assignment.roleName} from ${account.name}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {assigning && roles.data ? (
        <AssignRoleDialog
          title={`Give ${account.name} a role`}
          description={
            account.appId
              ? `It belongs to App ${account.appName ?? ""}, so the role applies there.`
              : "For the whole org or one App."
          }
          roles={roles.data}
          principal={{ type: "service_account", id: account.id }}
          apps={apps}
          {...(account.appId ? { appId: account.appId } : {})}
          assign={(input) => api("/authz/assignments", { json: input })}
          onClose={() => setAssigning(false)}
          onDone={() => {
            setAssigning(false);
            props.onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function DetailsTab(props: {
  account: ServiceAccountDetails;
  apiBase?: string | undefined;
  onChanged: () => void;
  onReload: () => void;
  onRemoved: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const { account } = props;
  const [name, setName] = useState(account.name);
  const [description, setDescription] = useState(account.description ?? "");
  const [problems, setProblems] = useState<string[]>([]);
  const [stale, setStale] = useState(false);
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState(false);
  const changed = name.trim() !== account.name || description.trim() !== (account.description ?? "");

  async function run(work: () => Promise<unknown>) {
    setPending(true);
    setProblems([]);
    setStale(false);
    try {
      await work();
      props.onChanged();
    } catch (error) {
      setProblems(refusalOf(error));
      setStale(isStale(error));
    } finally {
      setPending(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void run(() =>
      api<ServiceAccount>(`/service-accounts/${account.id}`, {
        method: "PATCH",
        json: { base: account.base, name: name.trim(), description: description.trim() || null },
      }),
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={save} className="flex flex-col gap-4" noValidate>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="sa-edit-name">Name</FieldLabel>
            <Input
              id="sa-edit-name"
              required
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="sa-edit-description">Description</FieldLabel>
            <Textarea
              id="sa-edit-description"
              maxLength={1000}
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
        </FieldGroup>
        <Problems title="That couldn't be done" items={problems} />
        <div className="flex flex-wrap justify-end gap-2">
          {stale ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setStale(false);
                setProblems([]);
                props.onReload();
              }}
            >
              Reload
            </Button>
          ) : null}
          <Button type="submit" disabled={pending || !changed || !name.trim()}>
            Save
          </Button>
        </div>
      </form>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Belongs to</dt>
        <dd>{belongsTo(account)}</dd>
        <dt className="text-muted-foreground">Created</dt>
        <dd className="tabular-nums">{formatTime(account.createdAt)}</dd>
        <dt className="text-muted-foreground">Last used (approximate)</dt>
        <dd className="tabular-nums">{formatTime(account.lastUsedAt)}</dd>
      </dl>
      <Separator />
      <section aria-labelledby="sa-status" className="flex flex-col gap-2">
        <h3 id="sa-status" className="text-sm font-medium">
          {account.status === "active" ? "Disable" : "Enable"}
        </h3>
        <p className="text-muted-foreground text-sm">
          {account.status === "active"
            ? "Its keys are refused from the next request until you enable it again."
            : "Its keys that haven't expired or been revoked work again."}
        </p>
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              void run(() =>
                api(`/service-accounts/${account.id}/${account.status === "active" ? "disable" : "enable"}`, {
                  json: {},
                }),
              )
            }
          >
            {account.status === "active" ? "Disable" : "Enable"}
          </Button>
        </div>
      </section>
      <Separator />
      <section aria-labelledby="sa-remove" className="flex flex-col gap-2">
        <h3 id="sa-remove" className="text-sm font-medium">
          Remove
        </h3>
        <p className="text-muted-foreground text-sm">Revokes its keys and removes its roles.</p>
        <div>
          <Button size="sm" variant="outline" onClick={() => setRemoving(true)}>
            Remove service account
          </Button>
        </div>
      </section>
      {removing ? (
        <RemoveDialog
          account={account}
          apiBase={props.apiBase}
          onClose={() => setRemoving(false)}
          onRemoved={props.onRemoved}
        />
      ) : null}
    </div>
  );
}

function RemoveDialog(props: {
  account: ServiceAccountDetails;
  apiBase?: string | undefined;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const { account } = props;
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const keys = account.usableKeys;

  async function remove() {
    setPending(true);
    setProblems([]);
    try {
      await api(`/service-accounts/${account.id}?confirmKeys=${keys}`, { method: "DELETE" });
      props.onRemoved();
    } catch (error) {
      setProblems(refusalOf(error));
      setPending(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && props.onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {account.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {keys === 0
              ? "It has no keys that work. Its roles are removed with it."
              : `This revokes ${keys} ${keys === 1 ? "key" : "keys"}, refused from the next request, and removes its roles.`}{" "}
            This can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Problems title="It wasn't removed" items={problems} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button onClick={() => void remove()} disabled={pending}>
            {keys === 0 ? "Remove" : `Remove and revoke ${keys} ${keys === 1 ? "key" : "keys"}`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ServiceAccountSheet(props: {
  accountId: string;
  initialTab?: SheetTab;
  apps: AppOption[];
  apiBase?: string | undefined;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
  onRemoved: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const details = useLoad(() => api<ServiceAccountDetails>(`/service-accounts/${props.accountId}`), [props.accountId]);
  const [tab, setTab] = useState<SheetTab>(props.initialTab ?? "keys");
  const [shown, setShown] = useState<CreatedKey | null>(null);
  const account = details.data;
  const changed = () => {
    details.reload();
    props.onChanged();
  };

  return (
    <Sheet open onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{account?.name ?? "Service account"}</SheetTitle>
          <SheetDescription>
            {account
              ? `${belongsTo(account)}. ${account.description ?? "A service account for agents, integrations and pipelines."}`
              : "Loading the service account."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          {details.status === "loading" && !account ? <Loading label="Loading the service account" /> : null}
          {details.status === "error" ? <LoadError message={details.error ?? ""} onRetry={details.reload} /> : null}
          {account ? (
            <>
              <div className="flex items-center gap-2">
                <AccountStatusBadge status={account.status} />
              </div>
              <Tabs value={tab} onValueChange={(value) => setTab(value as SheetTab)}>
                <TabsList>
                  <TabsTrigger value="keys">Keys</TabsTrigger>
                  <TabsTrigger value="roles">Roles</TabsTrigger>
                  <TabsTrigger value="details">Details</TabsTrigger>
                </TabsList>
                <TabsContent value="keys" className="pt-3">
                  <KeysTab
                    account={account}
                    apps={props.apps}
                    apiBase={props.apiBase}
                    onChanged={changed}
                    shown={shown}
                    onShown={setShown}
                  />
                </TabsContent>
                <TabsContent value="roles" className="pt-3">
                  <RolesTab account={account} apps={props.apps} apiBase={props.apiBase} onChanged={changed} />
                </TabsContent>
                <TabsContent value="details" className="pt-3">
                  <DetailsTab
                    key={account.base}
                    account={account}
                    apiBase={props.apiBase}
                    onChanged={changed}
                    onReload={details.reload}
                    onRemoved={props.onRemoved}
                  />
                </TabsContent>
              </Tabs>
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
