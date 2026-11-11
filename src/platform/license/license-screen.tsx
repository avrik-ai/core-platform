"use client";

/**
 * Admin › General Settings › License and modules (feature 009, US1, US4, contracts/http.md): the org's license key,
 * the installation's, the ids a customer sends to Avrik to get a key, each paid module's stage and sources, and its
 * seats and App use. Modeled on the template's settings pages, with cards and the data table pattern, like 007's
 * Single sign-on and SCIM screen. Only Org Owners reach it (`platform:license:manage`).
 */
import { type FormEvent, useState } from "react";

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
  Field,
  FieldDescription,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { messagesOf } from "../directory/api";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import { type LicenseStageName, type LicenseViewData, useLicenseApi } from "./api";

export type LicenseScreenProps = { apiBase?: string };

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const date = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : "—");

export const STAGE_LABELS: Record<LicenseStageName, string> = {
  "not-licensed": "Not licensed",
  active: "Active",
  expiring: "Expiring",
  grace: "Grace period",
  "read-only": "Read-only",
  locked: "Locked",
};

const STAGE_VARIANTS: Record<LicenseStageName, "default" | "secondary" | "destructive" | "outline"> = {
  "not-licensed": "outline",
  active: "default",
  expiring: "secondary",
  grace: "secondary",
  "read-only": "destructive",
  locked: "destructive",
};

const SOURCE_LABELS = { "org-key": "Org key", "installation-key": "Installation key", subscription: "Subscription" };
const REASONS: Record<string, string> = {
  malformed: "not a valid license key",
  "unknown-signer": "not signed by a key this console accepts",
  "invalid-signature": "changed since it was issued",
  "wrong-scope": "for another org or installation",
  "not-yet-valid": "not valid yet",
  ended: "ended, past its read-only period",
};

function endsText(module: { stage: LicenseStageName; endsAt: string | null }) {
  if (module.stage === "not-licensed") return "—";
  return module.endsAt ? date(module.endsAt) : "No end";
}

export function StageBadge({ stage }: { stage: LicenseStageName }) {
  return (
    <Badge variant={STAGE_VARIANTS[stage]} data-stage={stage}>
      {STAGE_LABELS[stage]}
    </Badge>
  );
}

function CopyValue(props: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{props.label}</span>
      <div className="flex items-center gap-2">
        <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">{props.value}</code>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Copy the ${props.label.toLowerCase()}`}
          onClick={() => {
            void navigator.clipboard?.writeText(props.value).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

export function LicenseScreen(props: LicenseScreenProps = {}) {
  const api = useLicenseApi(props.apiBase);
  const view = useLoad(() => api.view(), []);
  const [key, setKey] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (view.status === "loading" && !view.data) return <Loading label="Loading the license" />;
  if (view.status === "error" || !view.data) return <LoadError message={view.error ?? ""} onRetry={view.reload} />;
  const data = view.data;
  const orgKey = data.keys.find((item) => item.scope === "org");

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblems([]);
    try {
      await api.add(key);
      setKey("");
      setNotice(orgKey ? "The license key was replaced." : "The license key was added.");
      view.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.remove();
      setConfirmRemove(false);
      setNotice("The org's license key was removed.");
      view.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4" data-testid="license-screen">
      {notice ? (
        <p role="status" className="text-muted-foreground text-sm">
          {notice}
        </p>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>License</CardTitle>
          <CardDescription>
            {data.plan
              ? `Your org's plan is ${data.plan === "enterprise" ? "Enterprise" : "Pro"}.`
              : "Your org has no license key. Free modules and every platform feature work without one."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {data.keys.length === 0 ? (
            <Nothing title="No license key">Add the key Avrik sent you to use the paid modules it covers.</Nothing>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Customer</TableHead>
                  <TableHead>Edition</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Starts</TableHead>
                  <TableHead>Ends</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.keys.map((item) => (
                  <TableRow key={item.scope} data-testid={`license-key-${item.scope}`}>
                    <TableCell>
                      <div className="font-medium">{item.customer}</div>
                      <div className="text-muted-foreground text-xs">{item.licenseId}</div>
                    </TableCell>
                    <TableCell className="capitalize">{item.edition}</TableCell>
                    <TableCell>{item.scope === "org" ? "This org" : "This installation"}</TableCell>
                    <TableCell>{date(item.startsAt)}</TableCell>
                    <TableCell>{date(item.endsAt)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {item.test ? <Badge variant="outline">Test license</Badge> : null}
                        {item.invalid ? (
                          <Badge variant="destructive" title={item.invalid.reason}>
                            Invalid: {REASONS[item.invalid.reason] ?? item.invalid.reason}
                          </Badge>
                        ) : (
                          <Badge variant="secondary">Valid</Badge>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {data.canAddKeys ? (
            <form className="flex flex-col gap-2" onSubmit={add}>
              <Field>
                <FieldLabel htmlFor="license-key">
                  {orgKey ? "Replace the org's license key" : "Add a license key"}
                </FieldLabel>
                <Textarea
                  id="license-key"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  rows={4}
                  className="font-mono text-xs"
                  spellCheck={false}
                  placeholder="Paste the license key"
                />
                <FieldDescription>Keys are checked here, without contacting anyone.</FieldDescription>
              </Field>
              <Problems title="The key wasn't added" items={problems} />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={busy || key.trim() === ""}>
                  {orgKey ? "Replace key" : "Add key"}
                </Button>
                {orgKey ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => setConfirmRemove(true)}>
                    Remove key
                  </Button>
                ) : null}
              </div>
            </form>
          ) : (
            <p className="text-muted-foreground text-sm">Licenses for this console come from your subscription.</p>
          )}
          <div className="flex flex-wrap gap-6">
            <CopyValue label="Org id" value={data.orgId} />
            <CopyValue label="Installation id" value={data.installationId} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Paid modules</CardTitle>
          <CardDescription>Each paid module's license, from your keys and subscription.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.modules.length === 0 ? (
            <Nothing title="No paid modules">This console has no paid modules.</Nothing>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Module</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead>Ends</TableHead>
                  <TableHead>Next stage</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Limits</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.modules.map((module) => (
                  <TableRow key={module.moduleId} data-testid={`license-module-${module.moduleId}`}>
                    <TableCell>
                      <div className="font-medium">{module.label ?? module.moduleId}</div>
                      {module.installed ? null : <Badge variant="outline">Not installed</Badge>}
                    </TableCell>
                    <TableCell>
                      <StageBadge stage={module.stage} />
                    </TableCell>
                    <TableCell>{endsText(module)}</TableCell>
                    <TableCell>{date(module.nextStageAt)}</TableCell>
                    <TableCell>{module.sources.map((source) => SOURCE_LABELS[source]).join(", ") || "—"}</TableCell>
                    <TableCell>
                      {[
                        module.seats ? `${module.seats.holders.length} of ${module.seats.limit} seats` : null,
                        module.apps ? `${module.apps.used} of ${module.apps.limit} Apps` : null,
                      ]
                        .filter(Boolean)
                        .join(", ") || (module.stage === "not-licensed" ? "—" : "Unlimited")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {data.modules
        .filter((module) => module.seats || module.apps)
        .map((module) => (
          <ModuleLimits key={module.moduleId} module={module} api={api} onChanged={view.reload} />
        ))}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the org's license key?</AlertDialogTitle>
            <AlertDialogDescription>
              Paid modules it covers stop working unless your subscription or the installation's key covers them. No
              data is deleted, and adding a key again restores them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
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

type ModuleView = LicenseViewData["modules"][number];

function ModuleLimits(props: { module: ModuleView; api: ReturnType<typeof useLicenseApi>; onChanged: () => void }) {
  const { module, api } = props;
  const label = module.label ?? module.moduleId;
  const members = useLoad(
    () => (module.seats ? api.members().then((page) => page.items) : Promise.resolve([])),
    [module.moduleId],
  );
  const [person, setPerson] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [releasing, setReleasing] = useState<{ userId: string; name: string } | null>(null);
  const seats = module.seats;
  const seated = new Set(seats?.holders.map((holder) => holder.userId) ?? []);
  const waiting = new Set(seats?.withoutSeat.map((member) => member.userId) ?? []);
  const options = (members.data ?? [])
    .filter((member) => member.kind === "member" && !seated.has(member.id))
    .sort(
      (a, b) =>
        Number(waiting.has(b.id)) - Number(waiting.has(a.id)) || (a.name ?? a.email).localeCompare(b.name ?? b.email),
    );

  async function assign(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    try {
      await api.assignSeat(module.moduleId, person);
      setPerson("");
      props.onChanged();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function release() {
    if (!releasing) return;
    try {
      await api.releaseSeat(module.moduleId, releasing.userId);
      setReleasing(null);
      props.onChanged();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  return (
    <Card data-testid={`license-limits-${module.moduleId}`}>
      <CardHeader>
        <CardTitle>{label}</CardTitle>
        <CardDescription>
          {[
            seats ? `${seats.holders.length} of ${seats.limit} seats assigned` : null,
            module.apps ? `On in ${module.apps.used} of ${module.apps.limit} Apps` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {seats ? (
          <>
            {seats.holders.length === 0 ? (
              <Nothing title="No seats assigned">People need a seat as well as a role to use {label}.</Nothing>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Seat holder</TableHead>
                    <TableHead>Assigned</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {seats.holders.map((holder) => (
                    <TableRow key={holder.userId}>
                      <TableCell>
                        <div className="font-medium">{holder.name || holder.email}</div>
                        <div className="text-muted-foreground text-xs">{holder.email}</div>
                      </TableCell>
                      <TableCell>{date(holder.assignedAt)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {holder.overLimit ? <Badge variant="destructive">Over the limit</Badge> : null}
                          {holder.unused ? <Badge variant="outline">No role for {label}</Badge> : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setReleasing({ userId: holder.userId, name: holder.name || holder.email })}
                        >
                          Release
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {seats.withoutSeat.length ? (
              <div className="text-sm">
                <p className="font-medium">Waiting for a seat</p>
                <p className="text-muted-foreground">
                  {seats.withoutSeat.map((member) => member.name || member.email).join(", ")} hold {label} roles but
                  have no seat.
                </p>
              </div>
            ) : null}
            <form className="flex flex-wrap items-end gap-2" onSubmit={assign}>
              <Field className="min-w-64 flex-1">
                <FieldLabel htmlFor={`seat-${module.moduleId}`}>Assign a seat</FieldLabel>
                <NativeSelect
                  id={`seat-${module.moduleId}`}
                  value={person}
                  onChange={(event) => setPerson(event.target.value)}
                  disabled={members.status !== "ready"}
                >
                  <NativeSelectOption value="">Choose a member</NativeSelectOption>
                  {options.map((member) => (
                    <NativeSelectOption key={member.id} value={member.id}>
                      {member.name ? `${member.name} (${member.email})` : member.email}
                      {waiting.has(member.id) ? " · waiting" : ""}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Button type="submit" size="sm" disabled={!person}>
                Assign seat
              </Button>
            </form>
            <Problems title="The seat wasn't changed" items={problems} />
          </>
        ) : null}
        {module.apps ? (
          <div className="text-sm" data-testid={`license-apps-${module.moduleId}`}>
            <p className="font-medium">
              App use: {module.apps.used} of {module.apps.limit}
            </p>
            {module.apps.overLimit.length ? (
              <p className="text-destructive">
                Over the limit, so {label} is unavailable in: {module.apps.overLimit.map((app) => app.name).join(", ")}.
                Turn it off in an App, or add Apps to the license.
              </p>
            ) : (
              <p className="text-muted-foreground">Turning {label} on in more Apps than this is refused.</p>
            )}
          </div>
        ) : null}
      </CardContent>
      <AlertDialog open={releasing !== null} onOpenChange={(open) => !open && setReleasing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Release {releasing?.name}'s seat?</AlertDialogTitle>
            <AlertDialogDescription>
              They can't use {label} until they have a seat again. Their roles and data are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault();
                void release();
              }}
            >
              Release
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
