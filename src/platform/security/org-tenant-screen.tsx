"use client";

/**
 * Admin › Organization › Org tenant (feature 007, FR-033, contracts/shell.md): the org's details and Org Owners, and
 * its email domains with their verification state. Org Owners also get feature 005's ownership transfer and deletion,
 * on Admin › General. Modeled on the template's settings pages, with the data table pattern for domains.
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
  FieldLabel,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import { messagesOf, type OrgDomainRow, type OrgTenant, useSecurityApi } from "./api";

export type OrgTenantScreenProps = { apiBase?: string; paths?: { general?: string } };

export function OrgTenantScreen(props: OrgTenantScreenProps = {}) {
  const api = useSecurityApi(props.apiBase);
  const tenant = useLoad(() => api<OrgTenant>("/org/tenant"), []);
  const domains = useLoad(() => api<{ items: OrgDomainRow[] }>("/org/domains").then((body) => body.items), []);
  const [domain, setDomain] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(work: () => Promise<unknown>, done?: string) {
    setProblems([]);
    setNotice(null);
    try {
      await work();
      if (done) setNotice(done);
      domains.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    await act(
      () => api("/org/domains", { json: { domain } }),
      `Added ${domain}. Create its DNS record, then verify it.`,
    );
    setDomain("");
  }

  if (tenant.status === "loading" && !tenant.data) return <Loading label="Loading the organization" />;
  if (tenant.status === "error" || !tenant.data)
    return <LoadError message={tenant.error ?? ""} onRetry={tenant.reload} />;
  const org = tenant.data;

  return (
    <div className="flex flex-col gap-6" data-testid="org-tenant-screen">
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="text-xl leading-none">Tenant</CardTitle>
          <CardDescription>
            The organization's details.{" "}
            {props.paths?.general ? (
              <a className="underline underline-offset-4" href={props.paths.general}>
                Change them in General
              </a>
            ) : null}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <dl className="grid max-w-xl grid-cols-[10rem_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="truncate">{org.name}</dd>
            <dt className="text-muted-foreground">Address</dt>
            <dd className="truncate">{org.slug}</dd>
            <dt className="text-muted-foreground">Edition</dt>
            <dd className="capitalize">{org.edition}</dd>
            <dt className="text-muted-foreground">Created</dt>
            <dd className="tabular-nums">{org.createdAt.slice(0, 10)}</dd>
            <dt className="text-muted-foreground">Org Owners</dt>
            <dd>{org.owners.map((owner) => owner.name || owner.email).join(", ") || "None"}</dd>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="border-b">
          <CardTitle className="text-xl leading-none">Domains</CardTitle>
          <CardDescription>
            Prove the organization owns its email domains, so single sign-on can be required for them.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 pt-4">
          <form onSubmit={add} className="flex max-w-xl items-end gap-2">
            <Field className="flex-1">
              <FieldLabel htmlFor="tenant-domain">Add a domain</FieldLabel>
              <Input
                id="tenant-domain"
                placeholder="example.com"
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                required
              />
            </Field>
            <Button type="submit">Add domain</Button>
          </form>
          <Problems title="That didn't work" items={problems} />
          {notice ? (
            <p role="status" className="text-muted-foreground text-sm">
              {notice}
            </p>
          ) : null}
          {domains.status === "error" ? (
            <LoadError message={domains.error ?? ""} onRetry={domains.reload} />
          ) : domains.status === "loading" && !domains.data ? (
            <Loading label="Loading the domains" />
          ) : (domains.data ?? []).length === 0 ? (
            <Nothing title="No domains yet">Add the domain your people's email addresses use.</Nothing>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Domain</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>DNS record</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(domains.data ?? []).map((row) => (
                  <TableRow key={row.domain}>
                    <TableCell className="font-medium">{row.domain}</TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Badge variant={row.verifiedAt ? "secondary" : "outline"}>
                          {row.verifiedAt ? "Verified" : "Pending"}
                        </Badge>
                        {row.ssoRequired ? <Badge variant="outline">Single sign-on required</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-96">
                      {row.verifiedAt ? (
                        <span className="text-muted-foreground tabular-nums">{row.verifiedAt.slice(0, 10)}</span>
                      ) : (
                        <span
                          className="text-muted-foreground block truncate font-mono text-xs"
                          title={row.record.value}
                        >
                          TXT {row.record.name} = {row.record.value}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        {row.verifiedAt ? null : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void act(
                                () => api(`/org/domains/${encodeURIComponent(row.domain)}/verify`, { method: "POST" }),
                                `${row.domain} is verified.`,
                              )
                            }
                          >
                            Verify
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove ${row.domain}`}
                          onClick={() =>
                            void act(() => api(`/org/domains/${encodeURIComponent(row.domain)}`, { method: "DELETE" }))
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
        </CardContent>
      </Card>
    </div>
  );
}
