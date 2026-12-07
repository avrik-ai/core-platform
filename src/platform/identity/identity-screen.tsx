"use client";

/**
 * Admin › Security › Single sign-on and SCIM: the org's identity provider connections, with a test for each, single
 * sign-on required per verified domain, and SCIM tokens. Each feature's tabs show only while it's on. Without a license
 * that allows changes, where a product licenses the feature, adding and editing are disabled while removing and lifting
 * a requirement still work. Secrets are sent, never shown.
 */
import { type SubmitEvent, useState } from "react";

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
import { messagesOf, useDirectoryApi } from "../directory/api";
import { Nothing, Problems } from "../directory/parts";
import { useConsoleContext } from "../shell/console-context";
import { Listed } from "./listed";
import { ScimTokens } from "./scim-tokens";

export type ConnectionRow = {
  id: string;
  protocol: "oidc" | "saml";
  issuer: string;
  domains: string[];
  clientId: string | null;
  base: string;
  secretUnreadable: boolean;
};
export type DomainRow = {
  domain: string;
  verifiedAt: string | null;
  ssoRequired: boolean;
  record: { name: string; value: string };
};
type Check = { name: string; ok: boolean; message: string };

export type IdentityScreenProps = {
  apiBase?: string;
  /** Which features are on. */
  sso: boolean;
  scim: boolean;
  /** The license allows adding and changing settings. Removing always works. */
  canChange: boolean;
  /** The org's slug, for the link to Admin › Organization › Domains, where domains are added and verified. */
  orgSlug: string;
};

type Draft = {
  editing: ConnectionRow | null;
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

export function IdentityScreen(props: IdentityScreenProps) {
  if (!props.sso) {
    return (
      <Card data-testid="scim-screen">
        <CardHeader className="border-b">
          <CardTitle className="text-xl leading-none">SCIM provisioning</CardTitle>
          <CardDescription>
            Let the organization's identity provider add and remove people, and keep its groups as teams.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 pt-4">
          <ScimTokens
            {...(props.apiBase === undefined ? {} : { apiBase: props.apiBase })}
            canChange={props.canChange}
          />
        </CardContent>
      </Card>
    );
  }
  return <SsoScreen {...props} />;
}

function SsoScreen(props: IdentityScreenProps) {
  const api = useDirectoryApi(props.apiBase);
  // A single-org installation's addresses leave out the org.
  const domainsHref = `${useConsoleContext().orgMode === "single" ? "" : `/${props.orgSlug}`}/admin/org/domains`;
  const connections = useLoad(
    () => api<{ items: ConnectionRow[] }>("/org/sso/providers").then((body) => body.items),
    [],
  );
  const domains = useLoad(() => api<{ items: DomainRow[] }>("/org/sso/domains").then((body) => body.items), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [tested, setTested] = useState<{ id: string; ok: boolean; checks: Check[] } | null>(null);
  const [pending, setPending] = useState(false);

  async function act(work: () => Promise<unknown>) {
    setProblems([]);
    setPending(true);
    try {
      await work();
      connections.reload();
      domains.reload();
      return true;
    } catch (error) {
      setProblems(messagesOf(error));
      return false;
    } finally {
      setPending(false);
    }
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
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

  const edit = (row: ConnectionRow) =>
    setDraft({
      ...EMPTY,
      editing: row,
      protocol: row.protocol,
      id: row.id,
      domains: row.domains.join(", "),
      issuer: row.issuer,
      clientId: row.clientId ?? "",
    });

  return (
    <Card data-testid="sso-screen">
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">
          {props.scim ? "Single sign-on and SCIM" : "Single sign-on"}
        </CardTitle>
        <CardDescription>
          Connect the organization's identity provider, and require people to sign in with it.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-4">
        <Problems title="That didn't work" items={problems} />
        <Tabs defaultValue="connections">
          <TabsList>
            <TabsTrigger value="connections">Connections</TabsTrigger>
            <TabsTrigger value="domains">Domains</TabsTrigger>
            {props.scim ? <TabsTrigger value="scim">SCIM</TabsTrigger> : null}
          </TabsList>

          <TabsContent value="connections" className="flex flex-col gap-4 pt-4">
            <Listed
              loaded={connections}
              loading="Loading the connections"
              empty={<Nothing title="No connections yet">Connect a SAML or OIDC identity provider.</Nothing>}
            >
              {(items) => (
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
                    {items.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell>
                          <div className="flex items-center gap-2 font-medium">
                            {row.id}
                            {row.secretUnreadable ? <Badge variant="destructive">Enter the secret again</Badge> : null}
                          </div>
                          <div className="text-muted-foreground max-w-80 truncate text-xs">{row.issuer}</div>
                        </TableCell>
                        <TableCell className="uppercase">{row.protocol}</TableCell>
                        <TableCell>{row.domains.join(", ")}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={pending}
                              onClick={() =>
                                void act(async () =>
                                  setTested({
                                    id: row.id,
                                    ...(await api<{ ok: boolean; checks: Check[] }>(
                                      `/org/sso/providers/${encodeURIComponent(row.id)}/test`,
                                      { method: "POST" },
                                    )),
                                  }),
                                )
                              }
                            >
                              Test
                            </Button>
                            <Button size="sm" variant="ghost" disabled={!props.canChange} onClick={() => edit(row)}>
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Remove ${row.id}`}
                              disabled={pending}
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
            </Listed>
            {tested ? (
              <div role="status" className="rounded-md border p-3 text-sm" data-testid="connection-test">
                <p className="font-medium">
                  {tested.id}: {tested.ok ? "the test passed" : "the test failed"}
                </p>
                <ul className="mt-1 flex flex-col gap-1">
                  {tested.checks.map((check) => (
                    <li
                      key={check.name}
                      data-check={check.name}
                      className={check.ok ? "text-muted-foreground" : "text-destructive"}
                    >
                      {check.ok ? "✓" : "✗"} {check.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {draft ? (
              <ConnectionForm draft={draft} setDraft={setDraft} onSubmit={save} pending={pending} />
            ) : (
              <div>
                <Button disabled={!props.canChange} onClick={() => setDraft(EMPTY)}>
                  Add connection
                </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="domains" className="flex flex-col gap-3 pt-4">
            <p className="text-muted-foreground text-sm">
              Require single sign-on for a verified domain once its connection passes its test.{" "}
              <a className="underline underline-offset-4" href={domainsHref}>
                Add and verify domains
              </a>
            </p>
            <Listed
              loaded={domains}
              loading="Loading the domains"
              empty={<Nothing title="No domains yet">Add and verify the organization's domains first.</Nothing>}
            >
              {(items) => (
                <ul className="divide-y rounded-md border">
                  {items.map((row) => (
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
                          // Lifting a requirement works without a license; requiring needs one.
                          disabled={pending || !row.verifiedAt || (!row.ssoRequired && !props.canChange)}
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
            </Listed>
          </TabsContent>
          {props.scim ? (
            <TabsContent value="scim" className="flex flex-col gap-4 pt-4">
              <ScimTokens
                {...(props.apiBase === undefined ? {} : { apiBase: props.apiBase })}
                canChange={props.canChange}
              />
            </TabsContent>
          ) : null}
        </Tabs>
      </CardContent>
    </Card>
  );
}

function ConnectionForm(props: {
  draft: Draft;
  setDraft: (draft: Draft | null) => void;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
  pending: boolean;
}) {
  const { draft, setDraft } = props;
  return (
    <form onSubmit={props.onSubmit} className="flex max-w-xl flex-col gap-4 rounded-md border p-4">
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
              {draft.editing ? <FieldDescription>Leave it empty to keep the current secret.</FieldDescription> : null}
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
        <Button type="submit" disabled={props.pending}>
          {draft.editing ? "Save connection" : "Add connection"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
