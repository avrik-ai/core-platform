"use client";

import { type FormEvent, type ReactNode, useEffect, useState } from "react";

/**
 * The person's own Settings screens (005 US7, FR-026): Profile, Preferences, Account security, Personal API tokens, My
 * access and Organization. They follow the template's account settings layout: a card per section with a form. Each
 * acts only on the signed-in person's own records.
 */
import { MoreHorizontalIcon } from "lucide-react";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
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
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { StageBadge } from "../license/stage-badge";
import { ShowOnceSecret } from "../shared/show-once-secret";
import { useConsoleContext } from "../shell/console-context";
import { type DirectoryScreenProps, formatDate, messagesOf, useDirectoryApi } from "./api";
import { LANGUAGES, languageName, useZones } from "./org-screens";
import { LoadError, Loading, Nothing, Problems } from "./parts";

type SettingsProps = DirectoryScreenProps & { authBasePath?: string };

function SettingsCard(props: { title: string; description: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">{props.title}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent className="pt-4">{props.children}</CardContent>
    </Card>
  );
}

function Saved({ shown }: { shown: boolean }) {
  return shown ? (
    <p className="text-muted-foreground text-sm" role="status">
      Saved.
    </p>
  ) : null;
}

type Profile = {
  id: string;
  name: string;
  email: string;
  picture: string | null;
  timezone: string | null;
  locale: string | null;
};

export function ProfileScreen(props: SettingsProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const profile = useLoad(() => api<Profile>("/me/profile"), []);
  const [form, setForm] = useState<{ name: string; timezone: string; locale: string } | null>(null);
  // Set after an upload or removal; null inside means the picture was removed.
  const [picture, setPicture] = useState<{ value: string | null } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const zones = useZones(profile.data?.timezone);

  useEffect(() => {
    if (profile.data && !form)
      setForm({ name: profile.data.name, timezone: profile.data.timezone ?? "", locale: profile.data.locale ?? "" });
  }, [profile.data, form]);

  if (profile.status === "loading" && !profile.data) return <Loading label="Loading your profile" />;
  if (profile.status === "error" || !profile.data || !form)
    return <LoadError message={profile.error ?? ""} onRetry={profile.reload} />;
  const data = profile.data;
  const shownPicture = picture ? picture.value : data.picture;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setProblems([]);
    setSaved(false);
    try {
      await api("/me/profile", {
        method: "PATCH",
        json: { name: form.name, timezone: form.timezone || null, locale: form.locale || null },
      });
      setSaved(true);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function upload(file: File | null) {
    setProblems([]);
    try {
      const next = file
        ? await api<Profile>("/me/profile/picture", {
            method: "PUT",
            body: file,
            contentType: file.type || "application/octet-stream",
          })
        : await api<Profile>("/me/profile/picture", { method: "DELETE" });
      setPicture({ value: next.picture });
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  return (
    <SettingsCard title="Profile" description="How you appear to others, and your time zone and language.">
      <form onSubmit={save} className="flex max-w-xl flex-col gap-4">
        <div className="flex items-center gap-3">
          <Avatar className="size-12">
            {shownPicture ? <AvatarImage src={shownPicture} alt="" /> : null}
            <AvatarFallback>{data.name.charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="profile-picture">
              Picture
            </label>
            <input
              id="profile-picture"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="text-sm"
              onChange={(event) => void upload(event.target.files?.[0] ?? null)}
            />
            {shownPicture ? (
              <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => void upload(null)}>
                Remove the picture
              </Button>
            ) : null}
          </div>
        </div>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="profile-name">Name</FieldLabel>
            <Input
              id="profile-name"
              required
              maxLength={200}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="profile-email">Email</FieldLabel>
            <Input id="profile-email" value={data.email} readOnly disabled />
          </Field>
          <Field>
            <FieldLabel htmlFor="profile-timezone">Time zone</FieldLabel>
            <NativeSelect
              id="profile-timezone"
              value={form.timezone}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
            >
              <NativeSelectOption value="">The organization's default</NativeSelectOption>
              {zones.map((zone) => (
                <NativeSelectOption key={zone} value={zone}>
                  {zone}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="profile-locale">Language</FieldLabel>
            <NativeSelect
              id="profile-locale"
              value={form.locale}
              onChange={(e) => setForm({ ...form, locale: e.target.value })}
            >
              <NativeSelectOption value="">The organization's default</NativeSelectOption>
              {[...new Set([...(form.locale ? [form.locale] : []), ...LANGUAGES])].map((tag) => (
                <NativeSelectOption key={tag} value={tag}>
                  {languageName(tag)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </FieldGroup>
        <Problems title="Your profile wasn't saved" items={problems} />
        <Saved shown={saved} />
        <div>
          <Button type="submit">Save profile</Button>
        </div>
      </form>
    </SettingsCard>
  );
}

type Preferences = {
  theme: "light" | "dark" | "system";
  density: "compact" | "comfortable";
  defaultOrgId: string | null;
  defaultAppId: string | null;
};

export function PreferencesScreen(props: SettingsProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const preferences = useLoad(() => api<Preferences>("/me/preferences"), []);
  const orgs = useLoad(
    () => api<{ items: { id: string; name: string; scheduledForDeletion: boolean }[] }>("/me/orgs"),
    [],
  );
  const [form, setForm] = useState<Preferences | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (preferences.data && !form) setForm(preferences.data);
  }, [preferences.data, form]);

  if (preferences.status === "loading" && !preferences.data) return <Loading label="Loading your preferences" />;
  if (preferences.status === "error" || !form)
    return <LoadError message={preferences.error ?? ""} onRetry={preferences.reload} />;

  async function save(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    setSaved(false);
    try {
      setForm(await api<Preferences>("/me/preferences", { method: "PATCH", json: form }));
      setSaved(true);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  return (
    <SettingsCard title="Preferences" description="How the console looks for you, on every device you sign in on.">
      <form onSubmit={save} className="flex max-w-xl flex-col gap-4">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="pref-theme">Theme</FieldLabel>
            <NativeSelect
              id="pref-theme"
              value={form.theme}
              onChange={(e) => setForm({ ...form, theme: e.target.value as Preferences["theme"] })}
            >
              <NativeSelectOption value="system">Match my device</NativeSelectOption>
              <NativeSelectOption value="light">Light</NativeSelectOption>
              <NativeSelectOption value="dark">Dark</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="pref-density">Density</FieldLabel>
            <NativeSelect
              id="pref-density"
              value={form.density}
              onChange={(e) => setForm({ ...form, density: e.target.value as Preferences["density"] })}
            >
              <NativeSelectOption value="compact">Compact</NativeSelectOption>
              <NativeSelectOption value="comfortable">Comfortable</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="pref-org">Default organization</FieldLabel>
            <NativeSelect
              id="pref-org"
              value={form.defaultOrgId ?? ""}
              onChange={(e) => setForm({ ...form, defaultOrgId: e.target.value || null })}
            >
              <NativeSelectOption value="">The one I used last</NativeSelectOption>
              {(orgs.data?.items ?? [])
                .filter((org) => !org.scheduledForDeletion)
                .map((org) => (
                  <NativeSelectOption key={org.id} value={org.id}>
                    {org.name}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </Field>
        </FieldGroup>
        <Problems title="Your preferences weren't saved" items={problems} />
        <Saved shown={saved} />
        <div>
          <Button type="submit">Save preferences</Button>
        </div>
      </form>
    </SettingsCard>
  );
}

type Session = {
  id: string;
  token: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  updatedAt: string;
  createdAt: string;
};

/** The browser and device from a user agent, for the sessions list (research R12). */
export function describeAgent(agent: string | null | undefined): string {
  if (!agent) return "Unknown browser";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "A browser";
  const os = /Windows/.test(agent)
    ? "Windows"
    : /Mac OS X|Macintosh/.test(agent)
      ? "macOS"
      : /Android/.test(agent)
        ? "Android"
        : /iPhone|iPad/.test(agent)
          ? "iOS"
          : /Linux/.test(agent)
            ? "Linux"
            : "another system";
  return `${browser} on ${os}`;
}

export function AccountSecurityScreen(props: SettingsProps & { passwordSignIn?: boolean } = {}) {
  const base = props.authBasePath ?? "/api/auth";
  const call = async <T,>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await response.json().catch(() => ({}))) as T & { message?: string };
    if (!response.ok) throw new Error(data.message ?? "That couldn't be done.");
    return data;
  };
  const sessions = useLoad(() => call<Session[]>("/list-sessions"), []);
  const current = useLoad(() => call<{ session?: { token: string } } | null>("/get-session"), []);
  const accounts = useLoad(() => call<{ providerId: string }[]>("/list-accounts"), []);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [changed, setChanged] = useState(false);
  const hasPassword = (accounts.data ?? []).some((account) => account.providerId === "credential");
  const currentToken = current.data?.session?.token;

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    setChanged(false);
    try {
      await call("/change-password", { currentPassword, newPassword, revokeOtherSessions: true });
      setCurrentPassword("");
      setNewPassword("");
      setChanged(true);
      sessions.reload();
    } catch (error) {
      setProblems([error instanceof Error ? error.message : String(error)]);
    }
  }

  async function end(session: Session) {
    setProblems([]);
    try {
      await call("/revoke-session", { token: session.token });
      sessions.reload();
    } catch (error) {
      setProblems([error instanceof Error ? error.message : String(error)]);
    }
  }

  const columns: DataTableColumn<Session>[] = [
    {
      id: "device",
      header: "Device",
      accessor: (session) => describeAgent(session.userAgent),
      cell: (session) => (
        <span className="flex items-center gap-2">
          {describeAgent(session.userAgent)}
          {session.token === currentToken ? <Badge variant="secondary">This session</Badge> : null}
        </span>
      ),
      hideable: false,
    },
    { id: "ip", header: "IP address", accessor: (session) => session.ipAddress ?? "Unknown" },
    {
      id: "active",
      header: "Last active",
      accessor: (session) => session.updatedAt,
      cell: (session) => formatDate(session.updatedAt),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <SettingsCard title="Password" description="Changing it signs you out everywhere else.">
        {props.passwordSignIn === false ? (
          <p className="text-muted-foreground text-sm">
            This installation doesn't use passwords. You sign in with a provider such as Google or Microsoft.
          </p>
        ) : accounts.status === "ready" && !hasPassword ? (
          <p className="text-muted-foreground text-sm">
            You sign in with {(accounts.data ?? []).map((account) => account.providerId).join(", ") || "single sign-on"}
            , so there's no password to change here.
          </p>
        ) : (
          <form onSubmit={changePassword} className="flex max-w-md flex-col gap-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="current-password">Current password</FieldLabel>
                <Input
                  id="current-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-password">New password</FieldLabel>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <FieldDescription>At least 12 characters.</FieldDescription>
              </Field>
            </FieldGroup>
            {changed ? (
              <p className="text-muted-foreground text-sm" role="status">
                Your password changed, and your other sessions ended.
              </p>
            ) : null}
            <div>
              <Button type="submit">Change password</Button>
            </div>
          </form>
        )}
      </SettingsCard>
      <SettingsCard title="Sessions" description="Where you're signed in. End any session you don't recognize.">
        <Problems title="That couldn't be done" items={problems} />
        {sessions.status === "loading" && !sessions.data ? <Loading label="Loading your sessions" /> : null}
        {sessions.status === "error" ? <LoadError message={sessions.error ?? ""} onRetry={sessions.reload} /> : null}
        {sessions.data ? (
          <DataTable
            caption="Your sessions"
            columns={columns}
            getRowId={(session) => session.id}
            rows={sessions.data}
            emptyMessage="No sessions."
            rowActions={(session) =>
              session.token === currentToken ? null : (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void end(session)}
                  aria-label={`End the session on ${describeAgent(session.userAgent)}`}
                >
                  End
                </Button>
              )
            }
          />
        ) : null}
      </SettingsCard>
    </div>
  );
}

type Token = {
  id: string;
  orgId: string;
  appId: string | null;
  name: string;
  prefix: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export function PersonalTokensScreen(props: SettingsProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const tokens = useLoad(
    () => api<{ items: Token[] }>("/me/tokens").then((body) => body.items.filter((t) => !t.revokedAt)),
    [],
  );
  const apps = useLoad(() => api<{ items: { id: string; name: string }[] }>("/me/apps").then((body) => body.items), []);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [appId, setAppId] = useState("");
  const [days, setDays] = useState("90");
  const [shown, setShown] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const appName = (id: string | null) =>
    id ? (apps.data?.find((app) => app.id === id)?.name ?? "One App") : "Whole org";

  async function create(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    try {
      const result = await api<{ token: string }>("/me/tokens", {
        json: {
          name,
          ...(appId ? { appId } : {}),
          expiresAt: new Date(Date.now() + Number(days) * 86_400_000).toISOString(),
        },
      });
      setCreating(false);
      setName("");
      setShown(result.token);
      tokens.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function act(token: Token, action: "rotate" | "revoke") {
    setProblems([]);
    try {
      if (action === "rotate")
        setShown((await api<{ token: string }>(`/me/tokens/${token.id}/rotate`, { method: "POST", json: {} })).token);
      else await api(`/me/tokens/${token.id}`, { method: "DELETE" });
      tokens.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  const columns: DataTableColumn<Token>[] = [
    { id: "name", header: "Name", accessor: (token) => token.name, hideable: false },
    { id: "prefix", header: "Starts with", accessor: (token) => token.prefix },
    { id: "scope", header: "Can reach", accessor: (token) => appName(token.appId) },
    {
      id: "expires",
      header: "Expires",
      accessor: (token) => token.expiresAt ?? "",
      cell: (token) => formatDate(token.expiresAt),
    },
    {
      id: "used",
      header: "Last used",
      accessor: (token) => token.lastUsedAt ?? "",
      cell: (token) => formatDate(token.lastUsedAt),
    },
  ];

  return (
    <SettingsCard
      title="Personal API tokens"
      description="Tokens that act as you in this organization, for scripts and tools."
    >
      <div className="flex flex-col gap-3">
        {shown ? (
          <ShowOnceSecret secret={shown} label="the token" title="Copy your token now" secretTestId="new-token" />
        ) : null}
        <div>
          <Button size="sm" onClick={() => setCreating(true)}>
            New token
          </Button>
        </div>
        <Problems title="That couldn't be done" items={problems} />
        {tokens.status === "loading" && !tokens.data ? <Loading label="Loading your tokens" /> : null}
        {tokens.status === "error" ? <LoadError message={tokens.error ?? ""} onRetry={tokens.reload} /> : null}
        {tokens.data && tokens.data.length === 0 ? (
          <Nothing title="No tokens">Create one for a script or tool.</Nothing>
        ) : null}
        {tokens.data && tokens.data.length > 0 ? (
          <DataTable
            caption="Your personal tokens"
            columns={columns}
            getRowId={(token) => token.id}
            rows={tokens.data}
            emptyMessage="No tokens."
            rowActions={(token) => (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${token.name}`}>
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={() => void act(token, "rotate")}>Rotate</DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onSelect={() => void act(token, "revoke")}>
                      Revoke
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          />
        ) : null}
      </div>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New personal token</DialogTitle>
            <DialogDescription>It can do what you can do here, and stops working when it expires.</DialogDescription>
          </DialogHeader>
          <form onSubmit={create} className="flex flex-col gap-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="token-name">Name</FieldLabel>
                <Input
                  id="token-name"
                  required
                  maxLength={200}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="token-app">Can reach</FieldLabel>
                <NativeSelect id="token-app" value={appId} onChange={(e) => setAppId(e.target.value)}>
                  <NativeSelectOption value="">Everything I can reach in this org</NativeSelectOption>
                  {(apps.data ?? []).map((app) => (
                    <NativeSelectOption key={app.id} value={app.id}>{`Only App ${app.name}`}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="token-expiry">Expires after</FieldLabel>
                <NativeSelect id="token-expiry" value={days} onChange={(e) => setDays(e.target.value)}>
                  <NativeSelectOption value="7">7 days</NativeSelectOption>
                  <NativeSelectOption value="30">30 days</NativeSelectOption>
                  <NativeSelectOption value="90">90 days</NativeSelectOption>
                  <NativeSelectOption value="365">1 year</NativeSelectOption>
                </NativeSelect>
              </Field>
            </FieldGroup>
            <Problems title="The token wasn't created" items={problems} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button type="submit">Create token</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsCard>
  );
}

type MyAccess = {
  orgs: { id: string; name: string }[];
  teams: { id: string; name: string }[];
  apps: { id: string; name: string }[];
  assignments: { role: string; appId: string | null; appName: string | null; via: string }[];
  effective?: { modules: { id: string; label: string; actions: { action: string; label: string; state: string }[] }[] };
};

export function MyAccessScreen(props: SettingsProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const [appId, setAppId] = useState("");
  const access = useLoad(() => api<MyAccess>(`/me/access${appId ? `?app=${encodeURIComponent(appId)}` : ""}`), [appId]);
  if (access.status === "loading" && !access.data) return <Loading label="Loading your access" />;
  if (access.status === "error" || !access.data)
    return <LoadError message={access.error ?? ""} onRetry={access.reload} />;
  const data = access.data;
  const STATES: Record<string, string> = { allowed: "Allowed", some: "On some", denied: "Not allowed" };
  return (
    <SettingsCard
      title="My access"
      description="Your organizations, teams, Apps and roles. Ask an admin to change them."
    >
      <div className="flex flex-col gap-5 text-sm">
        <section className="flex flex-col gap-1">
          <h3 className="font-medium">Organizations</h3>
          <p>{data.orgs.map((org) => org.name).join(", ") || "None"}</p>
        </section>
        <section className="flex flex-col gap-1">
          <h3 className="font-medium">Teams here</h3>
          <p>{data.teams.map((team) => team.name).join(", ") || "None"}</p>
        </section>
        <section className="flex flex-col gap-1">
          <h3 className="font-medium">Roles here</h3>
          {data.assignments.length === 0 ? <p className="text-muted-foreground">No roles yet.</p> : null}
          <ul className="flex flex-col gap-1" aria-label="Your roles">
            {data.assignments.map((assignment) => (
              <li key={`${assignment.role}:${assignment.appId}:${assignment.via}`}>
                {assignment.role} · {assignment.appName ? `App ${assignment.appName}` : "whole org"}
                {assignment.via !== "direct" ? ` (via ${assignment.via})` : ""}
              </li>
            ))}
          </ul>
        </section>
        <section className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor="access-app">What you can do in an App</FieldLabel>
            <NativeSelect id="access-app" value={appId} onChange={(e) => setAppId(e.target.value)}>
              <NativeSelectOption value="">Choose an App…</NativeSelectOption>
              {data.apps.map((app) => (
                <NativeSelectOption key={app.id} value={app.id}>
                  {app.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {data.effective
            ? data.effective.modules.map((module) => (
                <div key={module.id} className="flex flex-col gap-1">
                  <h4 className="font-medium">{module.label}</h4>
                  <ul className="grid gap-1 sm:grid-cols-2">
                    {module.actions.map((action) => (
                      <li
                        key={action.action}
                        className="flex items-center justify-between gap-2 rounded border px-2 py-1"
                      >
                        <span>{action.label}</span>
                        <Badge variant={action.state === "allowed" ? "secondary" : "outline"}>
                          {STATES[action.state] ?? action.state}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            : null}
        </section>
      </div>
    </SettingsCard>
  );
}

type OrgView = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  licensedModules: {
    moduleId: string;
    label: string;
    expiresAt: string | null;
    stage?: "active" | "expiring" | "grace" | "read-only" | "locked";
    nextStageAt?: string | null;
  }[];
  plan?: "pro" | "enterprise" | null;
  requiresSso: boolean;
};

const PLAN_LABELS = { enterprise: "Enterprise", pro: "Pro", free: "Free" } as const;

export function OrganizationScreen(props: SettingsProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const { orgMode } = useConsoleContext();
  const view = useLoad(() => api<OrgView>("/me/organization"), []);
  if (view.status === "loading" && !view.data) return <Loading label="Loading the organization" />;
  if (view.status === "error" || !view.data) return <LoadError message={view.error ?? ""} onRetry={view.reload} />;
  const data = view.data;
  // A single-org installation never shows its org: this is the installation's plan (feature 013, contracts/ui.md).
  const single = orgMode === "single";
  return (
    <SettingsCard
      title={single ? "About this installation" : "Organization"}
      description={
        single
          ? "This installation's plan and the settings that affect you."
          : "The settings of your current organization that affect you."
      }
    >
      <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        {single ? null : (
          <>
            <dt className="text-muted-foreground">Name</dt>
            <dd className="flex items-center gap-2">
              <Avatar className="size-5 rounded-sm">
                {data.logo ? <AvatarImage src={data.logo} alt="" /> : null}
                <AvatarFallback className="rounded-sm text-[10px]">{data.name.charAt(0)}</AvatarFallback>
              </Avatar>
              {data.name}
            </dd>
            <dt className="text-muted-foreground">Address</dt>
            <dd>{data.slug}</dd>
          </>
        )}
        {data.requiresSso ? (
          <>
            {/* Shown only when the org has a sign-in requirement (feature 012, FR-005). */}
            <dt className="text-muted-foreground">Single sign-on</dt>
            <dd>Required</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Plan</dt>
        <dd data-testid="org-plan">{PLAN_LABELS[data.plan ?? "free"]}</dd>
        <dt className="text-muted-foreground">Licensed modules</dt>
        <dd>
          {data.licensedModules.length === 0 ? (
            "None"
          ) : (
            <ul className="flex flex-col gap-1" data-testid="org-licensed-modules">
              {data.licensedModules.map((module) => (
                <li key={module.moduleId} className="flex flex-wrap items-center gap-2" data-module={module.moduleId}>
                  <span>{module.label}</span>
                  {module.stage ? <StageBadge stage={module.stage} /> : null}
                  <span className="text-muted-foreground">
                    {module.expiresAt ? `Ends ${formatDate(module.expiresAt)}` : "No end date"}
                    {module.nextStageAt && module.stage !== "active"
                      ? ` · next stage ${formatDate(module.nextStageAt)}`
                      : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </SettingsCard>
  );
}
