"use client";

import { type FormEvent, useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Avatar,
  AvatarFallback,
  AvatarImage,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "../../ui/index";
import { useAccess } from "../authz/access-provider";
import { useLoad } from "../authz/api";
/**
 * The org's settings and lifecycle screens (005 US6; FR-021, FR-022, FR-022a to FR-022c): General settings with a logo,
 * a danger zone to hand over ownership or delete the org, creating an org, and the page where Org Owners review or
 * cancel a scheduled deletion. They follow the template's account settings layout.
 */
import { useConsoleContext } from "../shell/console-context";
import { type DirectoryScreenProps, messagesOf, query, useDirectoryApi } from "./api";
import { slugFrom } from "./apps-screen";
import { LoadError, Loading, Problems } from "./parts";

type OrgSettings = {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  timezone: string | null;
  locale: string | null;
  accentColor?: string | null;
  /** Feature 008: how long audit records are kept, in days; null keeps them forever. */
  auditRetentionDays?: number | null;
  base: string;
};

/** The audit log retention choices (AUDIT_RETENTION_DAYS), with Forever the default (008 FR-022). */
const RETENTION = [
  { days: 365, label: "1 year" },
  { days: 730, label: "2 years" },
  { days: 1095, label: "3 years" },
  { days: 2555, label: "7 years" },
] as const;

const LOCALES = ["en-US", "en-GB", "de-DE", "fr-FR", "es-ES", "it-IT", "nl-NL", "pt-BR", "ja-JP", "zh-CN"];

/** The time zones and languages to offer, with the current value included even when it isn't in the list. */
export function useZones(current: string | null | undefined) {
  const [zones, setZones] = useState<string[]>([]);
  useEffect(() => {
    setZones(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"]);
  }, []);
  return current && !zones.includes(current) ? [current, ...zones] : zones;
}

export function languageName(tag: string) {
  try {
    return new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export const LANGUAGES = LOCALES;

function OwnershipDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; apiBase?: string }) {
  const api = useDirectoryApi(props.apiBase);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; name: string | null; email: string }[]>([]);
  const [chosen, setChosen] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (q.trim().length < 2) return;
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

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    try {
      const { items: roles } = await api<{ items: { id: string; name: string; builtIn: boolean }[] }>("/authz/roles");
      const owner = roles.find((role) => role.builtIn && role.name === "Org Owner");
      if (!owner) throw new Error("The Org Owner role isn't available.");
      await api("/authz/assignments", {
        json: { roleId: owner.id, principal: { type: "user", id: chosen }, appId: null },
      });
      setDone(true);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Make someone else an Org Owner</AlertDialogTitle>
          <AlertDialogDescription>
            They get full control of the organization. You stay an Org Owner until you remove your own role on the Roles
            screen.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {done ? (
          <p className="text-sm" role="status">
            Done. They're now an Org Owner.
          </p>
        ) : (
          <form id="ownership-form" onSubmit={submit} className="flex flex-col gap-3">
            <Field>
              <FieldLabel htmlFor="owner-search">Find a member</FieldLabel>
              <Input id="owner-search" placeholder="Name or email" value={q} onChange={(e) => setQ(e.target.value)} />
            </Field>
            <NativeSelect aria-label="New Org Owner" value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <NativeSelectOption value="">{found.length ? "Choose…" : "Search first"}</NativeSelectOption>
              {found.map((person) => (
                <NativeSelectOption key={person.id} value={person.id}>
                  {person.name ? `${person.name} (${person.email})` : person.email}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Problems title="That didn't work" items={problems} />
          </form>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{done ? "Close" : "Cancel"}</AlertDialogCancel>
          {done ? null : (
            <Button type="submit" form="ownership-form" disabled={!chosen}>
              Make Org Owner
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Admin › General. With `customization` (feature 007, FR-031: the console's brand allows org customization), it also
 * edits the org's accent color, which the server checks for contrast.
 */
export function OrgSettingsScreen(props: DirectoryScreenProps & { customization?: boolean } = {}) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  // A single-org installation's one org isn't deleted from the console (feature 013, FR-009).
  const deletable = useConsoleContext().orgMode !== "single" && can("platform:org:delete");
  const settings = useLoad(() => api<OrgSettings>("/org/settings"), []);
  const [current, setCurrent] = useState<OrgSettings | null>(null);
  const shown = current ?? settings.data ?? null;
  const [form, setForm] = useState<{
    name: string;
    slug: string;
    timezone: string;
    locale: string;
    accent: string;
    retention: string;
  } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [owning, setOwning] = useState(false);
  const zones = useZones(shown?.timezone);

  useEffect(() => {
    if (shown && !form)
      setForm({
        name: shown.name,
        slug: shown.slug,
        timezone: shown.timezone ?? "",
        locale: shown.locale ?? "",
        accent: shown.accentColor ?? "",
        retention: shown.auditRetentionDays ? String(shown.auditRetentionDays) : "",
      });
  }, [shown, form]);

  if (settings.status === "loading" && !settings.data) return <Loading label="Loading the organization" />;
  if (settings.status === "error" || !shown || !form)
    return <LoadError message={settings.error ?? ""} onRetry={settings.reload} />;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!shown || !form) return;
    setProblems([]);
    setSaved(false);
    try {
      const next = await api<OrgSettings>("/org/settings", {
        method: "PATCH",
        json: {
          name: form.name,
          slug: form.slug,
          timezone: form.timezone || null,
          locale: form.locale || null,
          ...(props.customization ? { accentColor: form.accent.trim() || null } : {}),
          auditRetentionDays: form.retention ? Number(form.retention) : null,
          base: shown.base,
        },
      });
      setCurrent(next);
      setSaved(true);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function upload(file: File | null) {
    if (!shown) return;
    setProblems([]);
    try {
      const next = file
        ? await api<OrgSettings>(`/org/settings/logo${query({ base: shown.base })}`, {
            method: "PUT",
            body: file,
            contentType: file.type || "application/octet-stream",
          })
        : await api<OrgSettings>(`/org/settings/logo${query({ base: shown.base })}`, { method: "DELETE" });
      setCurrent(next);
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function remove() {
    try {
      await api("/org/deletion", { json: { confirmName } });
      window.location.assign(`/orgs/${shown?.id}/deletion`);
    } catch (error) {
      setDeleting(false);
      setProblems(messagesOf(error));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="text-xl leading-none">Organization</CardTitle>
          <CardDescription>The organization's name, address, logo and defaults.</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <form onSubmit={save} className="flex max-w-xl flex-col gap-4">
            <div className="flex items-center gap-3">
              <Avatar className="size-12 rounded-md">
                {shown.logo ? <AvatarImage src={shown.logo} alt="" /> : null}
                <AvatarFallback className="rounded-md">{shown.name.charAt(0).toUpperCase()}</AvatarFallback>
              </Avatar>
              <div className="flex flex-col gap-1">
                <label className="text-sm font-medium" htmlFor="org-logo">
                  Logo
                </label>
                <input
                  id="org-logo"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="text-sm"
                  onChange={(event) => void upload(event.target.files?.[0] ?? null)}
                />
                {shown.logo ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto p-0"
                    onClick={() => void upload(null)}
                  >
                    Remove the logo
                  </Button>
                ) : null}
              </div>
            </div>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="org-name">Name</FieldLabel>
                <Input
                  id="org-name"
                  required
                  maxLength={200}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="org-slug">Address</FieldLabel>
                <Input
                  id="org-slug"
                  required
                  maxLength={63}
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value })}
                />
                <FieldDescription>Links using the old address stop working when it changes.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="org-timezone">Default time zone</FieldLabel>
                <NativeSelect
                  id="org-timezone"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                >
                  <NativeSelectOption value="">Not set</NativeSelectOption>
                  {zones.map((zone) => (
                    <NativeSelectOption key={zone} value={zone}>
                      {zone}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="org-locale">Default language</FieldLabel>
                <NativeSelect
                  id="org-locale"
                  value={form.locale}
                  onChange={(e) => setForm({ ...form, locale: e.target.value })}
                >
                  <NativeSelectOption value="">Not set</NativeSelectOption>
                  {[...new Set([...(form.locale ? [form.locale] : []), ...LOCALES])].map((tag) => (
                    <NativeSelectOption key={tag} value={tag}>
                      {languageName(tag)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="org-audit-retention">Audit log retention</FieldLabel>
                <NativeSelect
                  id="org-audit-retention"
                  value={form.retention}
                  onChange={(e) => setForm({ ...form, retention: e.target.value })}
                >
                  {RETENTION.map((choice) => (
                    <NativeSelectOption key={choice.days} value={String(choice.days)}>
                      {choice.label}
                    </NativeSelectOption>
                  ))}
                  <NativeSelectOption value="">Forever</NativeSelectOption>
                </NativeSelect>
                <FieldDescription>
                  Records older than this are removed daily. Changes take effect at the next run.
                </FieldDescription>
              </Field>
              {props.customization ? (
                <Field>
                  <FieldLabel htmlFor="org-accent">Accent color</FieldLabel>
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="bg-primary size-8 shrink-0 rounded-md border"
                      style={/^#[0-9a-fA-F]{6}$/.test(form.accent) ? { background: form.accent } : undefined}
                    />
                    <Input
                      id="org-accent"
                      placeholder="#rrggbb"
                      maxLength={7}
                      value={form.accent}
                      onChange={(e) => setForm({ ...form, accent: e.target.value })}
                    />
                  </div>
                  <FieldDescription>
                    Used for buttons and highlights for your members in light mode. Leave it empty for the product's
                    color.
                  </FieldDescription>
                </Field>
              ) : null}
            </FieldGroup>
            <Problems title="The changes weren't saved" items={problems} />
            {saved ? (
              <p className="text-muted-foreground text-sm" role="status">
                Saved.
              </p>
            ) : null}
            <div>
              <Button type="submit">Save changes</Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {deletable || can("platform:role:grant-any") ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>Danger zone</CardTitle>
            <CardDescription>Changes that hand over or end the organization.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {can("platform:role:grant-any") ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">Make another member an Org Owner.</p>
                <Button variant="outline" size="sm" onClick={() => setOwning(true)}>
                  Make Org Owner
                </Button>
              </div>
            ) : null}
            {deletable ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  Delete the organization. Members lose access at once; Org Owners can cancel within 30 days.
                </p>
                <Button variant="destructive" size="sm" onClick={() => setDeleting(true)}>
                  Delete organization
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {owning ? (
        <OwnershipDialog
          open={owning}
          onOpenChange={setOwning}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
        />
      ) : null}
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {shown.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Every member loses access at once, and every Org Owner gets an email. Org Owners can cancel this for 30
              days; after that, only your installation's operator can restore it. Type the organization's name to
              confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input aria-label="Organization name" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={confirmName.trim() !== shown.name}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function CreateOrgScreen(props: DirectoryScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [edited, setEdited] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblems([]);
    try {
      await api("/orgs", { json: { name, slug } });
      window.location.assign(props.paths?.home ?? "/");
    } catch (error) {
      setProblems(messagesOf(error));
      setPending(false);
    }
  }

  return (
    <Card className="mx-auto w-full max-w-md">
      <CardHeader>
        <CardTitle className="text-xl">Create an organization</CardTitle>
        <CardDescription>You'll be its Org Owner, and can invite others once it exists.</CardDescription>
      </CardHeader>
      <form onSubmit={submit}>
        <CardContent className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-org-name">Name</FieldLabel>
              <Input
                id="new-org-name"
                required
                maxLength={200}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!edited) setSlug(slugFrom(e.target.value));
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-org-slug">Address</FieldLabel>
              <Input
                id="new-org-slug"
                required
                maxLength={63}
                value={slug}
                onChange={(e) => {
                  setEdited(true);
                  setSlug(e.target.value);
                }}
              />
            </Field>
          </FieldGroup>
          <Problems title="The organization wasn't created" items={problems} />
        </CardContent>
        <CardFooter className="pt-4">
          <Button type="submit" disabled={pending}>
            Create organization
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

export function OrgDeletionScreen(props: DirectoryScreenProps & { orgId: string; authBasePath?: string }) {
  const api = useDirectoryApi(props.apiBase);
  const deletion = useLoad(
    () => api<{ id: string; name: string; restorableUntil: string }>(`/orgs/${props.orgId}/deletion`),
    [props.orgId],
  );
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function cancel() {
    setPending(true);
    setProblems([]);
    try {
      await api(`/orgs/${props.orgId}/deletion`, { method: "DELETE" });
      await fetch(`${props.authBasePath ?? "/api/auth"}/core-platform/switch-org`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orgId: props.orgId }),
      });
      window.location.assign(props.paths?.home ?? "/");
    } catch (error) {
      setProblems(messagesOf(error));
      setPending(false);
    }
  }

  if (deletion.status === "loading") return <Loading label="Loading" />;
  if (deletion.status === "error" || !deletion.data)
    return <LoadError message={deletion.error ?? ""} onRetry={deletion.reload} />;
  const until = new Date(deletion.data.restorableUntil);
  return (
    <Card className="mx-auto w-full max-w-md">
      <CardHeader>
        <CardTitle className="text-xl">{deletion.data.name} is scheduled for deletion</CardTitle>
        <CardDescription>
          Its members can't reach it. As an Org Owner, you can cancel the deletion until {until.toLocaleString()}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Problems title="The deletion wasn't cancelled" items={problems} />
      </CardContent>
      <CardFooter>
        <Button onClick={() => void cancel()} disabled={pending}>
          Cancel the deletion
        </Button>
      </CardFooter>
    </Card>
  );
}
