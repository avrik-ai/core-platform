"use client";

import { type FormEvent, useState } from "react";

/**
 * Connecting an AWS account (006 US1, FR-001 to FR-004): details, then the setup in AWS with the connection's external
 * ID, then pasting the role ARN. The server makes every check; a refusal shows what to look at.
 */
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon } from "lucide-react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "../../ui/index";
import { DirectoryError, messagesOf, useDirectoryApi } from "../directory/api";
import { Problems } from "../directory/parts";
import {
  type AppOption,
  type CloudAccount,
  type CloudConnectionSetup,
  parseRegions,
  REFUSAL_CHECKLIST,
  REGION_PATTERN,
} from "./types";

type Step = "details" | "setup" | "role";

export type ConnectStart = {
  name?: string;
  expectedAccountId?: string;
  /** Reconnects this disconnected account (FR-020). */
  accountId?: string;
};

function CopyValue(props: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="bg-muted min-w-0 flex-1 truncate rounded-md px-2 py-1 font-mono text-xs">{props.value}</code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={`Copy ${props.label}`}
        onClick={async () => {
          await navigator.clipboard?.writeText(props.value).catch(() => undefined);
          setCopied(true);
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

export function ConnectSheet(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBase?: string | undefined;
  apps: AppOption[];
  /** Continue a pending connection, at its setup step. */
  resume?: CloudConnectionSetup | undefined;
  start?: ConnectStart | undefined;
  onConnected: (account: CloudAccount) => void;
  onChanged: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const base = props.apiBase ?? "/api/core-platform/v1";
  const [step, setStep] = useState<Step>(props.resume ? "setup" : "details");
  const [connection, setConnection] = useState<CloudConnectionSetup | undefined>(props.resume);
  const [name, setName] = useState(props.start?.name ?? "");
  const [expected, setExpected] = useState(props.start?.expectedAccountId ?? "");
  const [scopeKind, setScopeKind] = useState<"org" | "apps">("org");
  const [appIds, setAppIds] = useState<string[]>([]);
  const [defaultRegion, setDefaultRegion] = useState("");
  const [allowed, setAllowed] = useState("");
  const [roleArn, setRoleArn] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function startConnection(event: FormEvent) {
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
      const started = await api<CloudConnectionSetup>("/cloud/connections", {
        json: {
          provider: "aws",
          name,
          ...(expected.trim() ? { expectedAccountId: expected.trim() } : {}),
          scope: scopeKind === "org" ? { kind: "org" } : { kind: "apps", appIds },
          ...(defaultRegion.trim() ? { defaultRegion: defaultRegion.trim() } : {}),
          ...(regions.length ? { allowedRegions: regions } : {}),
          ...(props.start?.accountId ? { accountId: props.start.accountId } : {}),
        },
      });
      setConnection(started);
      setStep("setup");
      props.onChanged();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setPending(false);
    }
  }

  async function complete(event: FormEvent | null, confirmAccountId?: string) {
    event?.preventDefault();
    if (!connection) return;
    setProblems([]);
    setRefused(null);
    setPending(true);
    try {
      const account = await api<CloudAccount>(`/cloud/connections/${connection.id}/complete`, {
        json: { roleArn: roleArn.trim(), ...(confirmAccountId ? { confirmAccountId } : {}) },
      });
      props.onConnected(account);
    } catch (error) {
      const body = error instanceof DirectoryError ? (error.body as Record<string, unknown>) : {};
      if (body.code === "confirm_account" && typeof body.reachedAccountId === "string") {
        setConfirm(body.reachedAccountId);
      } else if (body.code === "refused") {
        setRefused(String(body.message ?? ""));
      } else {
        setProblems(messagesOf(error));
      }
      props.onChanged();
    } finally {
      setPending(false);
    }
  }

  const titles: Record<Step, string> = {
    details: props.start?.accountId ? "Reconnect a cloud account" : "Connect a cloud account",
    setup: "Set up access in AWS",
    role: "Paste the role",
  };

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{titles[step]}</SheetTitle>
          <SheetDescription>
            Step {step === "details" ? 1 : step === "setup" ? 2 : 3} of 3. The console reaches your account only through
            a role you create and can remove at any time. It never asks for access keys.
          </SheetDescription>
        </SheetHeader>

        {step === "details" ? (
          <form onSubmit={startConnection} className="flex flex-col gap-4 px-4 pb-4" noValidate>
            <FieldGroup>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">Provider</legend>
                <RadioGroup value="aws" aria-label="Provider">
                  <div className="flex items-center gap-2">
                    <RadioGroupItem id="cloud-provider-aws" value="aws" />
                    <Label htmlFor="cloud-provider-aws">Amazon Web Services</Label>
                  </div>
                  {["Microsoft Azure", "Google Cloud"].map((label) => (
                    <div key={label} className="flex items-center gap-2">
                      <RadioGroupItem id={`cloud-provider-${label}`} value={label} disabled />
                      <Label htmlFor={`cloud-provider-${label}`} className="text-muted-foreground">
                        {label}
                      </Label>
                      <Badge variant="outline">Coming later</Badge>
                    </div>
                  ))}
                </RadioGroup>
              </fieldset>
              <Field>
                <FieldLabel htmlFor="cloud-name">Name</FieldLabel>
                <Input
                  id="cloud-name"
                  required
                  maxLength={200}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="cloud-expected">AWS account number (optional)</FieldLabel>
                <Input
                  id="cloud-expected"
                  inputMode="numeric"
                  maxLength={12}
                  value={expected}
                  onChange={(e) => setExpected(e.target.value)}
                />
                <FieldDescription>12 digits. If you enter it, a role in any other account is refused.</FieldDescription>
              </Field>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">Available to</legend>
                <RadioGroup
                  value={scopeKind}
                  onValueChange={(value) => setScopeKind(value as "org" | "apps")}
                  aria-label="Available to"
                >
                  <div className="flex items-center gap-2">
                    <RadioGroupItem id="cloud-scope-org" value="org" />
                    <Label htmlFor="cloud-scope-org">The whole org, including Apps created later</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <RadioGroupItem id="cloud-scope-apps" value="apps" />
                    <Label htmlFor="cloud-scope-apps">Only the Apps I choose</Label>
                  </div>
                </RadioGroup>
                {scopeKind === "apps" ? (
                  <div className="flex flex-col gap-2 pl-6">
                    {props.apps.length === 0 ? (
                      <p className="text-muted-foreground text-sm">There are no Apps to choose.</p>
                    ) : null}
                    {props.apps.map((app) => (
                      <div key={app.id} className="flex items-center gap-2">
                        <Checkbox
                          id={`cloud-app-${app.id}`}
                          checked={appIds.includes(app.id)}
                          onCheckedChange={(checked) =>
                            setAppIds((current) =>
                              checked ? [...current, app.id] : current.filter((id) => id !== app.id),
                            )
                          }
                        />
                        <Label htmlFor={`cloud-app-${app.id}`}>{app.name}</Label>
                      </div>
                    ))}
                  </div>
                ) : null}
              </fieldset>
              <Field>
                <FieldLabel htmlFor="cloud-default-region">Default region (optional)</FieldLabel>
                <Input
                  id="cloud-default-region"
                  placeholder="eu-west-1"
                  value={defaultRegion}
                  onChange={(e) => setDefaultRegion(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="cloud-allowed-regions">Allowed regions (optional)</FieldLabel>
                <Input
                  id="cloud-allowed-regions"
                  placeholder="eu-west-1, eu-central-1"
                  value={allowed}
                  onChange={(e) => setAllowed(e.target.value)}
                />
                <FieldDescription>
                  Products can work only in these regions. Leave empty to allow every region.
                </FieldDescription>
              </Field>
            </FieldGroup>
            <Problems title="The connection wasn't started" items={problems} />
            <SheetFooter className="flex-row justify-end p-0">
              <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                Continue
              </Button>
            </SheetFooter>
          </form>
        ) : null}

        {step === "setup" && connection ? (
          <div className="flex flex-col gap-4 px-4 pb-4">
            <Field>
              <FieldLabel>External ID</FieldLabel>
              <CopyValue label="external ID" value={connection.externalId} />
              <FieldDescription>
                The role must require this value. It's unique to this connection and isn't a password.
              </FieldDescription>
            </Field>
            <div className="flex flex-wrap gap-2">
              {connection.oneClickUrl ? (
                <Button asChild size="sm">
                  <a href={connection.oneClickUrl} target="_blank" rel="noreferrer">
                    <ExternalLinkIcon data-icon="inline-start" />
                    Open in AWS
                  </a>
                </Button>
              ) : null}
              <Button asChild size="sm" variant="outline">
                <a href={`${base}/cloud/connections/${connection.id}/template`} download={connection.template.fileName}>
                  <DownloadIcon data-icon="inline-start" />
                  Download the template
                </a>
              </Button>
            </div>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
              {connection.instructions.map((instruction) => (
                <li key={instruction}>{instruction}</li>
              ))}
            </ol>
            <section aria-labelledby="cloud-grants" className="flex flex-col gap-2">
              <h3 id="cloud-grants" className="text-sm font-medium">
                What the role allows
              </h3>
              <ul className="flex flex-col gap-2 text-sm">
                {connection.grants.map((grant) => (
                  <li key={grant.label} className="flex flex-col">
                    <span>{grant.label}</span>
                    <span className="text-muted-foreground text-xs">{grant.description}</span>
                  </li>
                ))}
              </ul>
            </section>
            <p className="text-muted-foreground text-xs">
              This connection waits until {new Date(connection.expiresAt).toLocaleString()}. You can close this and come
              back to it.
            </p>
            <SheetFooter className="flex-row justify-end p-0">
              <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
                Finish later
              </Button>
              <Button type="button" onClick={() => setStep("role")}>
                I've created the role
              </Button>
            </SheetFooter>
          </div>
        ) : null}

        {step === "role" && connection ? (
          <form onSubmit={(event) => complete(event)} className="flex flex-col gap-4 px-4 pb-4" noValidate>
            <Field>
              <FieldLabel htmlFor="cloud-role-arn">Role ARN</FieldLabel>
              <Input
                id="cloud-role-arn"
                required
                placeholder="arn:aws:iam::111111111111:role/avrik-access"
                value={roleArn}
                onChange={(e) => {
                  setRoleArn(e.target.value);
                  setConfirm(null);
                }}
              />
              <FieldDescription>
                In CloudFormation, open the stack's Outputs tab and copy RoleArn. You can also find it in IAM, under
                Roles, on the role's summary.
              </FieldDescription>
            </Field>
            {refused ? (
              <Alert variant="destructive">
                <AlertTitle>AWS refused access to this role</AlertTitle>
                <AlertDescription>
                  <p>AWS gives the same answer for each of these, so check all three:</p>
                  <ul className="list-disc pl-5">
                    {REFUSAL_CHECKLIST.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}
            {confirm ? (
              <Alert>
                <AlertTitle>Connect AWS account {confirm}?</AlertTitle>
                <AlertDescription>
                  <p>This role reaches AWS account {confirm}. Confirm it's the account you meant to connect.</p>
                  <Button
                    type="button"
                    size="sm"
                    className="mt-2"
                    disabled={pending}
                    onClick={() => complete(null, confirm)}
                  >
                    Connect {confirm}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            <Problems title="The account wasn't connected" items={problems} />
            <SheetFooter className="flex-row justify-end p-0">
              <Button type="button" variant="outline" onClick={() => setStep("setup")}>
                Back
              </Button>
              <Button type="submit" disabled={pending || !roleArn.trim()}>
                Connect
              </Button>
            </SheetFooter>
          </form>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
