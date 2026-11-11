"use client";

import { type FormEvent, useState } from "react";

/**
 * The Members screen (005 US1, FR-006, FR-007): the org's members and pending invitations, with search and filters
 * that run on the server, invitations with roles, and suspend, reactivate and remove. Modeled on the playground's
 * users screen: a data table with a toolbar, row actions, dialogs and a detail sheet. Controls follow the page's
 * capability map; every change is checked again on the server.
 */
import { MailPlusIcon, MoreHorizontalIcon, SearchIcon } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardAction,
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
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  NativeSelect,
  NativeSelectOption,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Textarea,
} from "../../ui/index";
import { useAccess } from "../authz/access-provider";
import { useLoad } from "../authz/api";
import { type DirectoryScreenProps, formatDate, messagesOf, query, useDirectoryApi } from "./api";
import {
  type AppOption,
  LoadError,
  Loading,
  PersonCell,
  Problems,
  type RoleChoice,
  RoleChoices,
  type RoleOption,
  StatusBadge,
} from "./parts";

export type MemberRow = {
  kind: "member" | "invitation";
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  status: string;
  teams: { id: string; name: string }[];
  roles: {
    roleId: string;
    name: string;
    appId: string | null;
    appName: string | null;
    via: string;
    teamName?: string;
  }[];
  managed: boolean;
  lastActiveAt: string | null;
  base: string;
  invitation?: { expiresAt: string; skippedRoles: { roleId: string; appId: string | null; reason: string }[] };
};

type Page = { items: MemberRow[]; next: string | null };
type InviteResult = { email: string; outcome: string; emailFailed?: boolean };

const OUTCOMES: Record<string, string> = {
  invited: "Invited",
  replaced: "Invited again; the earlier link no longer works",
  "added-to-app": "Already a member; added to this App",
  "already-member": "Already a member",
  "reactivate-first": "Suspended; reactivate them first",
};

export const roleText = (role: MemberRow["roles"][number]) =>
  `${role.name} · ${role.appName ? `App ${role.appName}` : "whole org"}${role.via === "team" ? ` (via ${role.teamName})` : ""}`;

/** The invite dialog, also used by an App's Members tab with `appId` set (FR-001a). */
export function InviteDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBase?: string;
  roles: RoleOption[];
  apps: AppOption[];
  appId?: string;
  onDone: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [emails, setEmails] = useState("");
  const [roles, setRoles] = useState<RoleChoice[]>(props.appId ? [{ roleId: "", appId: props.appId }] : []);
  const [message, setMessage] = useState("");
  const [warned, setWarned] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [results, setResults] = useState<InviteResult[] | null>(null);
  const [pending, setPending] = useState(false);
  const chosen = roles.filter((role) => role.roleId);

  function reset() {
    setEmails("");
    setRoles(props.appId ? [{ roleId: "", appId: props.appId }] : []);
    setMessage("");
    setWarned(false);
    setProblems([]);
    setResults(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (chosen.length === 0 && !props.appId && !warned) {
      setWarned(true);
      return;
    }
    setPending(true);
    setProblems([]);
    try {
      const body = await api<{ results: InviteResult[] }>("/org/invitations", {
        json: {
          emails: emails.split(/[\s,;]+/).filter(Boolean),
          roles: chosen,
          ...(message.trim() ? { message: message.trim() } : {}),
          ...(props.appId ? { appId: props.appId } : {}),
        },
      });
      setResults(body.results);
      props.onDone();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset();
        props.onOpenChange(open);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{props.appId ? "Invite people to this App" : "Invite people"}</DialogTitle>
          <DialogDescription>Each address gets an email with a link that works once, for 7 days.</DialogDescription>
        </DialogHeader>
        {results ? (
          <div className="flex flex-col gap-3">
            <ul className="flex flex-col gap-1 text-sm">
              {results.map((result) => (
                <li key={result.email} className="flex items-center justify-between gap-2">
                  <span className="truncate">{result.email}</span>
                  <span className="text-muted-foreground text-xs">
                    {result.emailFailed
                      ? "Invited, but the email couldn't be sent. Resend it from the list."
                      : OUTCOMES[result.outcome]}
                  </span>
                </li>
              ))}
            </ul>
            <DialogFooter>
              <Button onClick={() => props.onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="invite-emails">Email addresses</FieldLabel>
                <Textarea
                  id="invite-emails"
                  required
                  rows={3}
                  value={emails}
                  onChange={(event) => setEmails(event.target.value)}
                  placeholder="ada@example.com, grace@example.com"
                />
                <FieldDescription>Up to 50, separated by commas or new lines.</FieldDescription>
              </Field>
              <RoleChoices
                idPrefix="invite"
                roles={props.roles}
                apps={props.apps}
                value={roles}
                onChange={(next) => {
                  setRoles(next);
                  setWarned(false);
                }}
                {...(props.appId ? { appId: props.appId } : {})}
              />
              <Field>
                <FieldLabel htmlFor="invite-message">Message (optional)</FieldLabel>
                <Textarea
                  id="invite-message"
                  rows={2}
                  maxLength={1000}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </Field>
            </FieldGroup>
            {warned ? (
              <Alert>
                <AlertTitle>No roles chosen</AlertTitle>
                <AlertDescription>
                  They'll join with no access until someone gives them a role. Send anyway, or add a role.
                </AlertDescription>
              </Alert>
            ) : null}
            <Problems title="The invitations weren't sent" items={problems} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {warned ? "Send without roles" : "Send invitations"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function MembersScreen(props: DirectoryScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<{ q: string; status: string; team: string }>({ q: "", status: "", team: "" });
  const [extra, setExtra] = useState<MemberRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const members = useLoad(async () => {
    const page = await api<Page>(`/org/members${query({ q: filters.q, status: filters.status, team: filters.team })}`);
    setExtra([]);
    setNext(page.next);
    return page;
  }, [filters.q, filters.status, filters.team]);
  const teams = useLoad(
    () =>
      can("platform:team:read")
        ? api<{ items: { id: string; name: string }[] }>("/org/teams").then((page) => page.items)
        : Promise.resolve([]),
    [],
  );
  const roles = useLoad(
    () =>
      can("platform:user:manage")
        ? api<{ items: RoleOption[] }>("/authz/roles").then((page) => page.items)
        : Promise.resolve([] as RoleOption[]),
    [],
  );
  const apps = useLoad(
    () =>
      can("platform:user:manage")
        ? api<{ apps: AppOption[] }>("/authz/directory").then((value) => value.apps)
        : Promise.resolve([] as AppOption[]),
    [],
  );
  const [inviting, setInviting] = useState(false);
  const [open, setOpen] = useState<MemberRow | null>(null);
  const [confirm, setConfirm] = useState<{ row: MemberRow; action: "suspend" | "remove" | "revoke" } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const rows = [...(members.data?.items ?? []), ...extra];

  async function loadMore() {
    if (!next) return;
    const page = await api<Page>(
      `/org/members${query({ q: filters.q, status: filters.status, team: filters.team, cursor: next })}`,
    );
    setExtra((current) => [...current, ...page.items]);
    setNext(page.next);
  }

  async function act(row: MemberRow, action: "suspend" | "reactivate" | "remove" | "resend" | "revoke") {
    setProblems([]);
    try {
      if (action === "suspend" || action === "reactivate")
        await api(`/org/members/${row.id}/${action}`, { json: { base: row.base } });
      else if (action === "remove")
        await api(`/org/members/${row.id}${query({ base: row.base })}`, { method: "DELETE" });
      else if (action === "resend") await api(`/org/invitations/${row.id}/resend`, { method: "POST", json: {} });
      else await api(`/org/invitations/${row.id}`, { method: "DELETE" });
      setConfirm(null);
      members.reload();
    } catch (error) {
      setConfirm(null);
      setProblems(messagesOf(error));
    }
  }

  const manage = can("platform:user:manage");
  const columns: DataTableColumn<MemberRow>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (row) => row.name ?? row.email,
      cell: (row) => <PersonCell name={row.name} email={row.email} image={row.image} />,
      hideable: false,
    },
    {
      id: "status",
      header: "Status",
      accessor: (row) => row.status,
      cell: (row) => (
        <span className="flex items-center gap-1">
          <StatusBadge status={row.status} />
          {row.managed ? <Badge variant="outline">Identity provider</Badge> : null}
        </span>
      ),
    },
    { id: "teams", header: "Teams", accessor: (row) => row.teams.map((team) => team.name).join(", ") || "None" },
    {
      id: "roles",
      header: "Roles",
      accessor: (row) => row.roles.length,
      cell: (row) =>
        row.roles.length === 0 ? (
          <span className="text-muted-foreground">No access</span>
        ) : (
          <span className="truncate">{row.roles.map((role) => role.name).join(", ")}</span>
        ),
    },
    {
      id: "active",
      header: "Last active",
      accessor: (row) => row.lastActiveAt ?? "",
      cell: (row) =>
        row.kind === "invitation" ? `Expires ${formatDate(row.invitation?.expiresAt)}` : formatDate(row.lastActiveAt),
    },
  ];

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Members</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Everyone in the org and everyone invited, with their teams and roles.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {manage ? (
            <Button
              size="sm"
              onClick={() => setInviting(true)}
              disabled={roles.status !== "ready" || apps.status !== "ready"}
            >
              <MailPlusIcon data-icon="inline-start" />
              Invite people
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Problems title="That couldn't be done" items={problems} />
        {members.status === "loading" && !members.data ? <Loading label="Loading members" /> : null}
        {members.status === "error" ? <LoadError message={members.error ?? ""} onRetry={members.reload} /> : null}
        {members.data ? (
          <DataTable
            caption="Members"
            hideSearch
            columns={columns}
            getRowId={(row) => `${row.kind}:${row.id}`}
            rows={rows}
            pageSizes={[100]}
            toolbar={
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setFilters((current) => ({ ...current, q: search.trim() }));
                }}
              >
                <InputGroup className="h-7 w-full md:w-64">
                  <InputGroupAddon align="inline-start">
                    <SearchIcon className="size-3.5" />
                  </InputGroupAddon>
                  <InputGroupInput
                    className="h-7"
                    aria-label="Search by name or email"
                    placeholder="Search by name or email"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </InputGroup>
                <NativeSelect
                  aria-label="Status"
                  size="sm"
                  value={filters.status}
                  onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}
                >
                  <NativeSelectOption value="">Every status</NativeSelectOption>
                  <NativeSelectOption value="active">Active</NativeSelectOption>
                  <NativeSelectOption value="suspended">Suspended</NativeSelectOption>
                  <NativeSelectOption value="invited">Invited</NativeSelectOption>
                </NativeSelect>
                {(teams.data ?? []).length > 0 ? (
                  <NativeSelect
                    aria-label="Team"
                    size="sm"
                    value={filters.team}
                    onChange={(event) => setFilters((current) => ({ ...current, team: event.target.value }))}
                  >
                    <NativeSelectOption value="">Every team</NativeSelectOption>
                    {(teams.data ?? []).map((team) => (
                      <NativeSelectOption key={team.id} value={team.id}>
                        {team.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ) : null}
              </form>
            }
            emptyMessage="No one matches this view."
            rowActions={(row) => (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${row.name ?? row.email}`}>
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    {row.kind === "member" ? (
                      <DropdownMenuItem onSelect={() => setOpen(row)}>View</DropdownMenuItem>
                    ) : null}
                    {manage && row.kind === "member" && row.status === "active" ? (
                      <DropdownMenuItem disabled={row.managed} onSelect={() => setConfirm({ row, action: "suspend" })}>
                        Suspend
                      </DropdownMenuItem>
                    ) : null}
                    {manage && row.kind === "member" && row.status === "suspended" ? (
                      <DropdownMenuItem disabled={row.managed} onSelect={() => void act(row, "reactivate")}>
                        Reactivate
                      </DropdownMenuItem>
                    ) : null}
                    {manage && row.kind === "member" ? (
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={row.managed}
                        onSelect={() => setConfirm({ row, action: "remove" })}
                      >
                        Remove from the org
                      </DropdownMenuItem>
                    ) : null}
                    {manage && row.kind === "invitation" && row.status !== "expired" ? (
                      <DropdownMenuItem onSelect={() => void act(row, "resend")}>Resend</DropdownMenuItem>
                    ) : null}
                    {manage && row.kind === "invitation" && row.status !== "expired" ? (
                      <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ row, action: "revoke" })}>
                        Revoke
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          />
        ) : null}
        {next ? (
          <div>
            <Button variant="outline" size="sm" onClick={() => void loadMore()}>
              Load more
            </Button>
          </div>
        ) : null}
        {rows.some((row) => row.managed) ? (
          <p className="text-muted-foreground text-xs">
            People marked "Identity provider" are managed by your org's identity provider. Change their membership
            there; their roles can still be changed here.
          </p>
        ) : null}
      </CardContent>

      {inviting ? (
        <InviteDialog
          open={inviting}
          onOpenChange={setInviting}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
          roles={roles.data ?? []}
          apps={apps.data ?? []}
          onDone={members.reload}
        />
      ) : null}

      <AlertDialog open={confirm !== null} onOpenChange={(value) => !value && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.action === "suspend"
                ? `Suspend ${confirm.row.name ?? confirm.row.email}?`
                : confirm?.action === "remove"
                  ? `Remove ${confirm.row.name ?? confirm.row.email} from the org?`
                  : `Revoke the invitation to ${confirm?.row.email}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.action === "suspend"
                ? "They lose access to this org at once and keep their roles, so reactivating them restores everything."
                : confirm?.action === "remove"
                  ? "They lose access at once, along with their roles and teams here. Their account and history are kept."
                  : "The link stops working."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault();
                if (confirm) void act(confirm.row, confirm.action);
              }}
            >
              {confirm?.action === "suspend" ? "Suspend" : confirm?.action === "remove" ? "Remove" : "Revoke"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={open !== null} onOpenChange={(value) => !value && setOpen(null)}>
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{open?.name ?? open?.email}</SheetTitle>
            <SheetDescription>{open?.email}</SheetDescription>
          </SheetHeader>
          {open ? (
            <div className="flex flex-col gap-4 px-4 text-sm">
              <div className="flex items-center gap-2">
                <StatusBadge status={open.status} />
                <span className="text-muted-foreground">Last active {formatDate(open.lastActiveAt)}</span>
              </div>
              <section className="flex flex-col gap-1">
                <h3 className="font-medium">Teams</h3>
                {open.teams.length === 0 ? <p className="text-muted-foreground">None</p> : null}
                {open.teams.map((team) => (
                  <p key={team.id}>{team.name}</p>
                ))}
              </section>
              <section className="flex flex-col gap-1">
                <h3 className="font-medium">Roles</h3>
                {open.roles.length === 0 ? <p className="text-muted-foreground">No access yet</p> : null}
                {open.roles.map((role) => (
                  <p key={`${role.roleId}:${role.appId}:${role.via}:${role.teamName ?? ""}`}>{roleText(role)}</p>
                ))}
                {props.paths?.roles ? (
                  <a className="text-primary underline-offset-4 hover:underline" href={props.paths.roles}>
                    Change roles on the Roles screen
                  </a>
                ) : null}
              </section>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </Card>
  );
}
