"use client";

/**
 * Admin › Security › Single sign-on and SCIM (feature 007, FR-033a, contracts/shell.md): identity provider connections
 * with a test, the single sign-on requirement per verified domain, and SCIM tokens. Modeled on the template's settings
 * pages, with the data table pattern for each list. Secrets are shown once and never again.
 */
import { type FormEvent, useState } from "react";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import {
  type ConnectionCheck,
  messagesOf,
  type OrgDomainRow,
  type ScimConnectionRow,
  type SsoConnectionRow,
  useSecurityApi,
} from "./api";

export type SingleSignOnScreenProps = { apiBase?: string; paths?: { tenant?: string } };

type Draft = {
  editing: SsoConnectionRow | null;
  protocol: "oidc" | "saml";
  id: string;
  domains: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  metadata: string;
};

const EMPTY: Draft = {
  editing: null,
  protocol: "oidc",
  id: "",
  domains: "",
  issuer: "",
  clientId: "",
  clientSecret: "",
  metadata: "",
};

export function SingleSignOnScreen(props: SingleSignOnScreenProps = {}) {
  const api = useSecurityApi(props.apiBase);
  const connections = useLoad(() => api<{ items: SsoConnectionRow[] }>("/org/sso/providers").then((b) => b.items), []);
  const domains = useLoad(() => api<{ items: OrgDomainRow[] }>("/org/sso/domains").then((b) => b.items), []);
  const tokens = useLoad(() => api<{ items: ScimConnectionRow[] }>("/org/scim/tokens").then((b) => b.items), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [tested, setTested] = useState<{ id: string; ok: boolean; checks: ConnectionCheck[] } | null>(null);
  const [created, setCreated] = useState<{ token: string; baseUrl: string } | null>(null);
  const [tokenName, setTokenName] = useState("");

  async function act(work: () => Promise<unknown>) {
    setProblems([]);
    try {
      await work();
      connections.reload();
      domains.reload();
      tokens.reload();
      return true;
    } catch (error) {
      setProblems(messagesOf(error));
      return false;
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const config =
      draft.protocol === "oidc"
        ? {
            issuer: draft.issuer,
            clientId: draft.clientId,
            ...(draft.clientSecret ? { clientSecret: draft.clientSecret } : {}),
          }
        : { metadata: draft.metadata };
    const body = {
      domains: draft.domains
        .split(",")
        .map((domain) => domain.trim())
        .filter(Boolean),
      kind: draft.protocol,
      config,
    };
    const ok = await act(() =>
      draft.editing
        ? api(`/org/sso/providers/${encodeURIComponent(draft.editing.id)}`, {
            method: "PUT",
            json: { ...body, base: draft.editing.base },
          })
        : api("/org/sso/providers", { json: { ...body, id: draft.id } }),
    );
    if (ok) setDraft(null);
  }

  return (
    <Card data-testid="single-sign-on-screen">
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">Single sign-on and SCIM</CardTitle>
        <CardDescription>Connect the organization's identity provider, and provision people from it.</CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        <Problems title="That didn't work" items={problems} />
        <Tabs defaultValue="connections">
          <TabsList>
            <TabsTrigger value="connections">Connections</TabsTrigger>
            <TabsTrigger value="domains">Domains</TabsTrigger>
            <TabsTrigger value="scim">SCIM</TabsTrigger>
          </TabsList>

          <TabsContent value="connections" className="flex flex-col gap-4 pt-4">
            {connections.status === "error" ? (
              <LoadError message={connections.error ?? ""} onRetry={connections.reload} />
            ) : connections.status === "loading" && !connections.data ? (
              <Loading label="Loading the connections" />
            ) : (connections.data ?? []).length === 0 ? (
              <Nothing title="No connections yet">Connect a SAML or OIDC identity provider.</Nothing>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Connection</TableHead>
                    <TableHead>Protocol</TableHead>
                    <TableHead>Domains</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(connections.data ?? []).map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <div className="font-medium">{row.id}</div>
                        <div className="text-muted-foreground max-w-80 truncate text-xs">{row.issuer}</div>
                      </TableCell>
                      <TableCell className="uppercase">{row.protocol}</TableCell>
                      <TableCell>{row.domains.join(", ")}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void act(async () =>
                                setTested({
                                  id: row.id,
                                  ...(await api<{ ok: boolean; checks: ConnectionCheck[] }>(
                                    `/org/sso/providers/${encodeURIComponent(row.id)}/test`,
                                    { method: "POST" },
                                  )),
                                }),
                              )
                            }
                          >
                            Test
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setDraft({
                                ...EMPTY,
                                editing: row,
                                protocol: row.protocol,
                                id: row.id,
                                domains: row.domains.join(", "),
                                issuer: row.issuer,
                                clientId: row.clientId ?? "",
                              })
                            }
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Remove ${row.id}`}
                            onClick={() =>
                              void act(() =>
                                api(`/org/sso/providers/${encodeURIComponent(row.id)}`, { method: "DELETE" }),
                              )
                            }
                          >
                            Remove
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {tested ? (
              <div role="status" className="rounded-md border p-3 text-sm" data-testid="connection-test">
                <p className="font-medium">
                  {tested.id}: {tested.ok ? "the test passed" : "the test failed"}
                </p>
                <ul className="mt-1 flex flex-col gap-1">
                  {tested.checks.map((check) => (
                    <li key={check.name} className={check.ok ? "text-muted-foreground" : "text-destructive"}>
                      {check.ok ? "✓" : "✗"} {check.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {draft ? (
              <form onSubmit={save} className="flex max-w-xl flex-col gap-4 rounded-md border p-4">
                <FieldGroup>
                  {draft.editing ? null : (
                    <>
                      <Field>
                        <FieldLabel htmlFor="sso-protocol">Protocol</FieldLabel>
                        <NativeSelect
                          id="sso-protocol"
                          value={draft.protocol}
                          onChange={(event) => setDraft({ ...draft, protocol: event.target.value as "oidc" | "saml" })}
                        >
                          <NativeSelectOption value="oidc">OIDC</NativeSelectOption>
                          <NativeSelectOption value="saml">SAML</NativeSelectOption>
                        </NativeSelect>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="sso-id">Name</FieldLabel>
                        <Input
                          id="sso-id"
                          required
                          placeholder="okta"
                          value={draft.id}
                          onChange={(event) => setDraft({ ...draft, id: event.target.value })}
                        />
                        <FieldDescription>Lowercase letters, numbers and hyphens.</FieldDescription>
                      </Field>
                    </>
                  )}
                  <Field>
                    <FieldLabel htmlFor="sso-domains">Domains</FieldLabel>
                    <Input
                      id="sso-domains"
                      required
                      placeholder="example.com"
                      value={draft.domains}
                      onChange={(event) => setDraft({ ...draft, domains: event.target.value })}
                    />
                    <FieldDescription>Verified domains, separated by commas.</FieldDescription>
                  </Field>
                  {draft.protocol === "oidc" ? (
                    <>
                      <Field>
                        <FieldLabel htmlFor="sso-issuer">Issuer</FieldLabel>
                        <Input
                          id="sso-issuer"
                          required
                          type="url"
                          value={draft.issuer}
                          onChange={(event) => setDraft({ ...draft, issuer: event.target.value })}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="sso-client-id">Client ID</FieldLabel>
                        <Input
                          id="sso-client-id"
                          required
                          value={draft.clientId}
                          onChange={(event) => setDraft({ ...draft, clientId: event.target.value })}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="sso-client-secret">Client secret</FieldLabel>
                        <Input
                          id="sso-client-secret"
                          type="password"
                          autoComplete="off"
                          required={!draft.editing}
                          value={draft.clientSecret}
                          onChange={(event) => setDraft({ ...draft, clientSecret: event.target.value })}
                        />
                        {draft.editing ? (
                          <FieldDescription>Leave it empty to keep the current secret.</FieldDescription>
                        ) : null}
                      </Field>
                    </>
                  ) : (
                    <Field>
                      <FieldLabel htmlFor="sso-metadata">Identity provider metadata (XML)</FieldLabel>
                      <Textarea
                        id="sso-metadata"
                        required
                        rows={6}
                        value={draft.metadata}
                        onChange={(event) => setDraft({ ...draft, metadata: event.target.value })}
                      />
                    </Field>
                  )}
                </FieldGroup>
                <div className="flex gap-2">
                  <Button type="submit">{draft.editing ? "Save connection" : "Add connection"}</Button>
                  <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <div>
                <Button onClick={() => setDraft(EMPTY)}>Add connection</Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="domains" className="flex flex-col gap-3 pt-4">
            <p className="text-muted-foreground text-sm">
              Require single sign-on for a verified domain once its connection passes its test.{" "}
              {props.paths?.tenant ? (
                <a className="underline underline-offset-4" href={props.paths.tenant}>
                  Add and verify domains in Org tenant
                </a>
              ) : null}
            </p>
            {domains.status === "error" ? (
              <LoadError message={domains.error ?? ""} onRetry={domains.reload} />
            ) : domains.status === "loading" && !domains.data ? (
              <Loading label="Loading the domains" />
            ) : (domains.data ?? []).length === 0 ? (
              <Nothing title="No domains yet">Add and verify the organization's domains in Org tenant.</Nothing>
            ) : (
              <ul className="divide-y rounded-md border">
                {(domains.data ?? []).map((row) => (
                  <li key={row.domain} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="flex items-center gap-2">
                      <span className="font-medium">{row.domain}</span>
                      {row.verifiedAt ? null : <Badge variant="outline">Not verified</Badge>}
                    </span>
                    <label className="flex items-center gap-2" htmlFor={`require-${row.domain}`}>
                      Require single sign-on
                      <Switch
                        id={`require-${row.domain}`}
                        checked={row.ssoRequired}
                        disabled={!row.verifiedAt}
                        onCheckedChange={(required) =>
                          void act(() =>
                            api(`/org/domains/${encodeURIComponent(row.domain)}/sso-required`, {
                              method: "PUT",
                              json: { required },
                            }),
                          )
                        }
                      />
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="scim" className="flex flex-col gap-4 pt-4">
            <form
              className="flex max-w-xl items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void act(async () => {
                  setCreated(
                    await api<{ token: string; baseUrl: string }>("/org/scim/tokens", { json: { name: tokenName } }),
                  );
                  setTokenName("");
                });
              }}
            >
              <Field className="flex-1">
                <FieldLabel htmlFor="scim-name">New token for</FieldLabel>
                <Input
                  id="scim-name"
                  required
                  placeholder="Okta"
                  value={tokenName}
                  onChange={(event) => setTokenName(event.target.value)}
                />
              </Field>
              <Button type="submit">Create token</Button>
            </form>
            {created ? (
              <div role="status" className="rounded-md border p-3 text-sm" data-testid="scim-token">
                <p className="font-medium">Copy the token now. It won't be shown again.</p>
                <p className="mt-1 font-mono text-xs break-all">{created.token}</p>
                <p className="text-muted-foreground mt-1 text-xs break-all">SCIM base URL: {created.baseUrl}</p>
              </div>
            ) : null}
            {tokens.status === "error" ? (
              <LoadError message={tokens.error ?? ""} onRetry={tokens.reload} />
            ) : tokens.status === "loading" && !tokens.data ? (
              <Loading label="Loading the SCIM tokens" />
            ) : (tokens.data ?? []).length === 0 ? (
              <Nothing title="No SCIM tokens">Create one for your identity provider's provisioning.</Nothing>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Prefix</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Last sync</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(tokens.data ?? []).map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="font-medium">{row.name}</TableCell>
                      <TableCell className="font-mono text-xs">{row.prefix}</TableCell>
                      <TableCell className="tabular-nums">{row.createdAt.slice(0, 10)}</TableCell>
                      <TableCell className="tabular-nums">
                        {row.lastUsedAt?.slice(0, 16).replace("T", " ") ?? "Never"}
                      </TableCell>
                      <TableCell className="text-right">
                        {row.revokedAt ? (
                          <Badge variant="outline">Revoked</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Revoke ${row.name}`}
                            onClick={() => void act(() => api(`/org/scim/tokens/${row.id}`, { method: "DELETE" }))}
                          >
                            Revoke
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
