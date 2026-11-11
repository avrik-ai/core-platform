"use client";

import { type FormEvent, useState } from "react";

/**
 * One cloud account (006 US2, US4): its details, latest check with warnings by module, check and connection history,
 * and for managers testing, changing, disconnecting and reconnecting. App Admins see the read-only parts.
 */
import { RefreshCwIcon } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Checkbox,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { messagesOf, useDirectoryApi } from "../directory/api";
import { LoadError, Loading, Problems } from "../directory/parts";
import { CheckOutcome, StatusBadge } from "./parts";
import {
  type AppOption,
  type CloudAccount,
  type CloudAccountDetails,
  type CloudCheck,
  formatTime,
  OUTCOME_LABELS,
  parseRegions,
  REGION_PATTERN,
  scopeLabel,
  TRIGGER_LABELS,
} from "./types";

function Warnings(props: { check: CloudCheck; modules: Map<string, string> }) {
  if (props.check.warnings.length === 0) return null;
  const groups = new Map<string, CloudCheck["warnings"]>();
  for (const warning of props.check.warnings) {
    const key = warning.module ? (props.modules.get(warning.module) ?? warning.module) : "The account";
    groups.set(key, [...(groups.get(key) ?? []), warning]);
  }
  return (
    <div className="flex flex-col gap-2">
      {[...groups.entries()].map(([group, warnings]) => (
        <div key={group} className="flex flex-col gap-1">
          <span className="text-sm font-medium">{group}</span>
          <ul className="text-muted-foreground list-disc pl-5 text-sm">
            {warnings.map((warning) => (
              <li key={`${warning.kind}-${warning.action ?? warning.region ?? warning.message}`}>{warning.message}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function EditForm(props: {
  account: CloudAccountDetails;
  apps: AppOption[];
  apiBase?: string | undefined;
  onSaved: (account: CloudAccount) => void;
  onCancel: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [name, setName] = useState(props.account.name);
  const [scopeKind, setScopeKind] = useState<"org" | "apps">(props.account.scope.kind);
  const [appIds, setAppIds] = useState<string[]>(
    props.account.scope.kind === "apps" ? props.account.scope.apps.filter((a) => !a.removed).map((a) => a.id) : [],
  );
  const [defaultRegion, setDefaultRegion] = useState(props.account.defaultRegion ?? "");
  const [allowed, setAllowed] = useState(props.account.allowedRegions.join(", "));
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setProblems([]);
    const regions = parseRegions(allowed);
    const bad = [defaultRegion.trim(), ...regions].filter((region) => region && !REGION_PATTERN.test(region));
    if (bad.length) {
      setProblems([`Use region names, such as eu-west-1: ${bad.join(", ")}`]);
      return;
    }
    setPending(true);
    try {
      const saved = await api<CloudAccount>(`/cloud/accounts/${props.account.id}`, {
        method: "PATCH",
        json: {
          base: props.account.base,
          name,
          scope: scopeKind === "org" ? { kind: "org" } : { kind: "apps", appIds },
          defaultRegion: defaultRegion.trim() || null,
          allowedRegions: regions,
        },
      });
      props.onSaved(saved);
    } catch (error) {
      setProblems(messagesOf(error));
      setPending(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4" noValidate>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="cloud-edit-name">Name</FieldLabel>
          <Input id="cloud-edit-name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Available to</legend>
          <RadioGroup
            value={scopeKind}
            onValueChange={(value) => setScopeKind(value as "org" | "apps")}
            aria-label="Available to"
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="cloud-edit-scope-org" value="org" />
              <Label htmlFor="cloud-edit-scope-org">The whole org</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="cloud-edit-scope-apps" value="apps" />
              <Label htmlFor="cloud-edit-scope-apps">Only the Apps I choose</Label>
            </div>
          </RadioGroup>
          {scopeKind === "apps" ? (
            <div className="flex flex-col gap-2 pl-6">
              {props.apps.map((app) => (
                <div key={app.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`cloud-edit-app-${app.id}`}
                    checked={appIds.includes(app.id)}
                    onCheckedChange={(checked) =>
                      setAppIds((current) => (checked ? [...current, app.id] : current.filter((id) => id !== app.id)))
                    }
                  />
                  <Label htmlFor={`cloud-edit-app-${app.id}`}>{app.name}</Label>
                </div>
              ))}
            </div>
          ) : null}
        </fieldset>
        <Field>
          <FieldLabel htmlFor="cloud-edit-default-region">Default region</FieldLabel>
          <Input
            id="cloud-edit-default-region"
            value={defaultRegion}
            onChange={(e) => setDefaultRegion(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="cloud-edit-allowed-regions">Allowed regions</FieldLabel>
          <Input id="cloud-edit-allowed-regions" value={allowed} onChange={(e) => setAllowed(e.target.value)} />
          <FieldDescription>Leave empty to allow every region.</FieldDescription>
        </Field>
      </FieldGroup>
      <Problems title="The account wasn't changed" items={problems} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function DisconnectDialog(props: {
  account: CloudAccountDetails;
  apiBase?: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (account: CloudAccount) => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [typed, setTyped] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  async function disconnect(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblems([]);
    try {
      props.onDone(
        await api<CloudAccount>(`/cloud/accounts/${props.account.id}/disconnect`, {
          json: { base: props.account.base, confirmName: typed },
        }),
      );
    } catch (error) {
      setProblems(messagesOf(error));
      setPending(false);
    }
  }
  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      <AlertDialogContent>
        <form onSubmit={disconnect} className="flex flex-col gap-4" noValidate>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {props.account.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Products can't get new access to this account from the next request. Access they already have lasts until
              it expires, at most an hour. To end it at once, delete the role, or its CloudFormation stack, in AWS.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Field>
            <FieldLabel htmlFor="cloud-disconnect-name">Account name</FieldLabel>
            <Input id="cloud-disconnect-name" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <FieldDescription>Type {props.account.name} to confirm.</FieldDescription>
          </Field>
          <Problems title="The account wasn't disconnected" items={problems} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={pending || typed !== props.account.name}>
              Disconnect
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function AccountSheet(props: {
  accountId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBase?: string | undefined;
  apps: AppOption[];
  modules: Map<string, string>;
  onChanged: () => void;
  onReconnect: (account: CloudAccountDetails) => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const details = useLoad(() => api<CloudAccountDetails>(`/cloud/accounts/${props.accountId}`), [props.accountId]);
  const [editing, setEditing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const account = details.data;

  async function test() {
    setTesting(true);
    setProblems([]);
    try {
      await api<CloudCheck>(`/cloud/accounts/${props.accountId}/test`, { json: {} });
      details.reload();
      props.onChanged();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setTesting(false);
    }
  }

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{account?.name ?? "Cloud account"}</SheetTitle>
          <SheetDescription>
            {account ? `AWS account ${account.providerAccountId}` : "Loading the account's details."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          {details.status === "loading" && !account ? <Loading label="Loading the account" /> : null}
          {details.status === "error" ? <LoadError message={details.error ?? ""} onRetry={details.reload} /> : null}
          {account && editing ? (
            <EditForm
              account={account}
              apps={props.apps}
              apiBase={props.apiBase}
              onCancel={() => setEditing(false)}
              onSaved={() => {
                setEditing(false);
                details.reload();
                props.onChanged();
              }}
            />
          ) : null}
          {account && !editing ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={account.status} />
                {account.simulated ? <Badge variant="outline">Simulated</Badge> : null}
              </div>
              {account.status === "error" && account.statusReason ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {account.statusReason} Failing since {formatTime(account.failingSince)}.
                  </AlertDescription>
                </Alert>
              ) : null}
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Available to</dt>
                <dd>{scopeLabel(account.scope)}</dd>
                <dt className="text-muted-foreground">Default region</dt>
                <dd>{account.defaultRegion ?? "None"}</dd>
                <dt className="text-muted-foreground">Allowed regions</dt>
                <dd>{account.allowedRegions.length ? account.allowedRegions.join(", ") : "Every region"}</dd>
                <dt className="text-muted-foreground">Last used</dt>
                <dd>{formatTime(account.lastUsedAt)}</dd>
                <dt className="text-muted-foreground">Connected</dt>
                <dd>
                  {formatTime(account.connectedAt)}
                  {account.connectedBy ? ` by ${account.connectedBy.name}` : ""}
                </dd>
                {account.canManage && account.externalId ? (
                  <>
                    <dt className="text-muted-foreground">External ID</dt>
                    <dd className="font-mono text-xs break-all">{account.externalId}</dd>
                    <dt className="text-muted-foreground">Role ARN</dt>
                    <dd className="font-mono text-xs break-all">{account.roleArn}</dd>
                  </>
                ) : null}
              </dl>
              {account.canManage ? (
                <div className="flex flex-wrap gap-2">
                  {account.status === "disconnected" ? (
                    <Button size="sm" onClick={() => props.onReconnect(account)}>
                      Reconnect
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" onClick={test} disabled={testing}>
                        <RefreshCwIcon data-icon="inline-start" />
                        Test now
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                        Edit
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setDisconnecting(true)}>
                        Disconnect
                      </Button>
                    </>
                  )}
                </div>
              ) : null}
              <Problems title="The account wasn't tested" items={problems} />
              <Separator />
              <section aria-labelledby="cloud-latest-check" className="flex flex-col gap-2">
                <h3 id="cloud-latest-check" className="text-sm font-medium">
                  Latest check
                </h3>
                {account.lastCheck ? (
                  <>
                    <CheckOutcome check={account.lastCheck} />
                    <Warnings check={account.lastCheck} modules={props.modules} />
                  </>
                ) : (
                  <p className="text-muted-foreground text-sm">Not checked yet.</p>
                )}
              </section>
              <section aria-labelledby="cloud-check-history" className="flex flex-col gap-2">
                <h3 id="cloud-check-history" className="text-sm font-medium">
                  Check history
                </h3>
                <ul className="flex flex-col gap-1 text-sm">
                  {account.checks.map((check) => (
                    <li key={`${check.at}-${check.trigger}`} className="flex flex-wrap justify-between gap-2">
                      <span>
                        {TRIGGER_LABELS[check.trigger]}: {OUTCOME_LABELS[check.outcome]}
                      </span>
                      <span className="text-muted-foreground tabular-nums">{formatTime(check.at)}</span>
                    </li>
                  ))}
                </ul>
              </section>
              <section aria-labelledby="cloud-connection-history" className="flex flex-col gap-2">
                <h3 id="cloud-connection-history" className="text-sm font-medium">
                  Connections
                </h3>
                <ul className="flex flex-col gap-1 text-sm">
                  {account.connections.map((connection) => (
                    <li key={connection.id} className="flex flex-wrap justify-between gap-2">
                      <span>
                        {connection.status === "completed" ? "Connected" : connection.status}
                        {connection.createdBy ? ` by ${connection.createdBy.name}` : ""}
                      </span>
                      <span className="text-muted-foreground tabular-nums">{formatTime(connection.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </section>
              <DisconnectDialog
                account={account}
                apiBase={props.apiBase}
                open={disconnecting}
                onOpenChange={setDisconnecting}
                onDone={() => {
                  setDisconnecting(false);
                  details.reload();
                  props.onChanged();
                }}
              />
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
