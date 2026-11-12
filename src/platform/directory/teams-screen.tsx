"use client";

import { type FormEvent, useEffect, useState } from "react";

/**
 * The Teams screen (005 US4, FR-014 to FR-016): teams, their members and their roles. Modeled on the playground's users
 * screen: a data table, a create dialog and a detail sheet. Teams the identity provider manages keep their membership
 * controls disabled, with the reason; their roles can still change.
 */
import { MoreHorizontalIcon, PlusIcon, XIcon } from "lucide-react";

import {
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
  FieldGroup,
  FieldLabel,
  Input,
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
import { allPages, type DirectoryScreenProps, messagesOf, query, useDirectoryApi } from "./api";
import { ListCapNote } from "./list-cap-note";
import {
  type AppOption,
  LoadError,
  Loading,
  Nothing,
  PersonCell,
  Problems,
  type RoleChoice,
  RoleChoices,
  type RoleOption,
} from "./parts";

type TeamRow = {
  id: string;
  name: string;
  description: string | null;
  members: number;
  managed: boolean;
  base: string;
};
type TeamDetail = TeamRow & {
  people: { id: string; name: string; email: string; image: string | null }[];
  roles: { assignmentId: string; roleId: string; name: string; appId: string | null; appName: string | null }[];
};

function TeamSheet(props: { teamId: string; apiBase?: string; onClose: () => void; onChanged: () => void }) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const team = useLoad(() => api<TeamDetail>(`/org/teams/${props.teamId}`), [props.teamId]);
  const roles = useLoad(
    () =>
      can("platform:role:assign")
        ? api<{ items: RoleOption[] }>("/authz/roles").then((page) => page.items)
        : Promise.resolve([] as RoleOption[]),
    [],
  );
  const apps = useLoad(
    () =>
      can("platform:role:assign")
        ? api<{ apps: AppOption[] }>("/authz/directory").then((d) => d.apps)
        : Promise.resolve([] as AppOption[]),
    [],
  );
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; name: string | null; email: string }[]>([]);
  const [chosen, setChosen] = useState("");
  const [newRoles, setNewRoles] = useState<RoleChoice[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const manage = can("platform:team:manage") && !team.data?.managed;

  useEffect(() => {
    if (q.trim().length < 2) {
      setFound([]);
      return;
    }
    const timer = setTimeout(() => {
      void api<{ items: { kind: string; id: string; name: string | null; email: string }[] }>(
        `/org/members${query({ q, status: "active" })}`,
      ).then(
        (body) => setFound(body.items.filter((row) => row.kind === "member")),
        () => setFound([]),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [q, api]);

  async function run(work: () => Promise<unknown>) {
    setProblems([]);
    try {
      await work();
      team.reload();
      props.onChanged();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  const data = team.data;
  return (
    <Sheet open onOpenChange={(open) => !open && props.onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{data?.name ?? "Team"}</SheetTitle>
          <SheetDescription>{data?.description ?? "Members and the roles the team gives them."}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-6 text-sm">
          {team.status === "loading" && !data ? <Loading label="Loading the team" /> : null}
          {team.status === "error" ? <LoadError message={team.error ?? ""} onRetry={team.reload} /> : null}
          <Problems title="That couldn't be done" items={problems} />
          {data ? (
            <>
              {data.managed ? (
                <p className="text-muted-foreground">
                  Your identity provider manages this team's members. Change them there; its roles can change here.
                </p>
              ) : null}
              <section className="flex flex-col gap-2">
                <h3 className="font-medium">Members</h3>
                {data.people.length === 0 ? <p className="text-muted-foreground">No members yet.</p> : null}
                <ul className="flex flex-col gap-1">
                  {data.people.map((person) => (
                    <li key={person.id} className="flex items-center justify-between gap-2">
                      <PersonCell name={person.name} email={person.email} image={person.image} />
                      {manage ? (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove ${person.name} from the team`}
                          onClick={() =>
                            void run(() => api(`/org/teams/${data.id}/members/${person.id}`, { method: "DELETE" }))
                          }
                        >
                          <XIcon />
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {manage ? (
                  <form
                    className="flex flex-col gap-2"
                    onSubmit={(event: FormEvent) => {
                      event.preventDefault();
                      if (chosen)
                        void run(async () => {
                          await api(`/org/teams/${data.id}/members`, { json: { userIds: [chosen] } });
                          setChosen("");
                          setQ("");
                        });
                    }}
                  >
                    <Field>
                      <FieldLabel htmlFor="team-member-search">Add a member</FieldLabel>
                      <Input
                        id="team-member-search"
                        placeholder="Name or email"
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                      />
                    </Field>
                    <div className="flex gap-2">
                      <NativeSelect
                        aria-label="Member to add"
                        value={chosen}
                        onChange={(e) => setChosen(e.target.value)}
                      >
                        <NativeSelectOption value="">{found.length ? "Choose…" : "Search first"}</NativeSelectOption>
                        {found.map((person) => (
                          <NativeSelectOption key={person.id} value={person.id}>
                            {person.name ? `${person.name} (${person.email})` : person.email}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                      <Button type="submit" size="sm" disabled={!chosen}>
                        Add
                      </Button>
                    </div>
                  </form>
                ) : null}
              </section>
              <section className="flex flex-col gap-2">
                <h3 className="font-medium">Roles</h3>
                {data.roles.length === 0 ? (
                  <p className="text-muted-foreground">This team gives no roles yet.</p>
                ) : null}
                <ul className="flex flex-col gap-1">
                  {data.roles.map((role) => (
                    <li key={role.assignmentId} className="flex items-center justify-between gap-2">
                      <span>
                        {role.name} · {role.appName ? `App ${role.appName}` : "whole org"}
                      </span>
                      {can("platform:role:assign") ? (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove ${role.name} from the team`}
                          onClick={() =>
                            void run(() => api(`/authz/assignments/${role.assignmentId}`, { method: "DELETE" }))
                          }
                        >
                          <XIcon />
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {can("platform:role:assign") && roles.data && apps.data ? (
                  <form
                    className="flex flex-col gap-2"
                    onSubmit={(event: FormEvent) => {
                      event.preventDefault();
                      void run(async () => {
                        for (const choice of newRoles.filter((value) => value.roleId)) {
                          await api("/authz/assignments", {
                            json: {
                              roleId: choice.roleId,
                              principal: { type: "team", id: data.id },
                              appId: choice.appId,
                            },
                          });
                        }
                        setNewRoles([]);
                      });
                    }}
                  >
                    <RoleChoices
                      idPrefix="team-role"
                      roles={roles.data}
                      apps={apps.data}
                      value={newRoles}
                      onChange={setNewRoles}
                    />
                    {newRoles.length > 0 ? (
                      <div>
                        <Button type="submit" size="sm">
                          Give these roles
                        </Button>
                      </div>
                    ) : null}
                  </form>
                ) : null}
              </section>
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function CreateTeamDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBase?: string;
  onCreated: (id: string) => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [problems, setProblems] = useState<string[]>([]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    try {
      const team = await api<TeamDetail>("/org/teams", {
        json: { name, ...(description.trim() ? { description: description.trim() } : {}) },
      });
      props.onCreated(team.id);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New team</DialogTitle>
          <DialogDescription>Give roles to a team, and everyone in it gets them.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="team-name">Name</FieldLabel>
              <Input id="team-name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="team-description">Description (optional)</FieldLabel>
              <Textarea
                id="team-description"
                rows={2}
                maxLength={1000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </FieldGroup>
          <Problems title="The team wasn't created" items={problems} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Create team</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TeamsScreen(props: DirectoryScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const teams = useLoad(() => allPages<{ items: TeamRow[]; next: string | null }>(api, "/org/teams"), []);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  async function remove(team: TeamRow) {
    setProblems([]);
    try {
      await api(`/org/teams/${team.id}${query({ base: team.base })}`, { method: "DELETE" });
      teams.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  const columns: DataTableColumn<TeamRow>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (team) => team.name,
      cell: (team) => (
        <span className="flex items-center gap-2">
          {team.name}
          {team.managed ? <Badge variant="outline">Identity provider</Badge> : null}
        </span>
      ),
      sortable: true,
      hideable: false,
    },
    { id: "members", header: "Members", accessor: (team) => team.members, numeric: true, sortable: true },
    { id: "description", header: "Description", accessor: (team) => team.description ?? "" },
  ];

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Teams</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Groups of members, and the roles they share.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {can("platform:team:manage") ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <PlusIcon data-icon="inline-start" />
              New team
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Problems title="That couldn't be done" items={problems} />
        {teams.status === "loading" && !teams.data ? <Loading label="Loading teams" /> : null}
        {teams.status === "error" ? <LoadError message={teams.error ?? ""} onRetry={teams.reload} /> : null}
        {teams.data && teams.data.items.length === 0 ? (
          <Nothing title="No teams yet">Create a team to give roles to many people at once.</Nothing>
        ) : null}
        <ListCapNote truncated={teams.data?.truncated} what="teams" />
        {teams.data && teams.data.items.length > 0 ? (
          <DataTable
            caption="Teams"
            columns={columns}
            getRowId={(team) => team.id}
            rows={teams.data.items}
            emptyMessage="No teams match."
            rowActions={(team) => (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${team.name}`}>
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={() => setOpen(team.id)}>Open</DropdownMenuItem>
                    {can("platform:team:manage") ? (
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={team.managed}
                        onSelect={() => void remove(team)}
                      >
                        Delete
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          />
        ) : null}
      </CardContent>
      {creating ? (
        <CreateTeamDialog
          open={creating}
          onOpenChange={setCreating}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
          onCreated={(id) => {
            setCreating(false);
            teams.reload();
            setOpen(id);
          }}
        />
      ) : null}
      {open ? (
        <TeamSheet
          teamId={open}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
          onClose={() => setOpen(null)}
          onChanged={teams.reload}
        />
      ) : null}
    </Card>
  );
}
