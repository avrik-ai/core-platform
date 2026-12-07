"use client";

/**
 * Admin › Organization › Domains: the org's email domains, the DNS TXT record that proves each one, verifying it, and
 * removing it. Single sign-on and SCIM both use them. Without a license that allows changes, where a product licenses
 * the feature, adding and verifying are disabled; removing still works.
 */
import { useState } from "react";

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
import { messagesOf, useDirectoryApi } from "../directory/api";
import { Nothing, Problems } from "../directory/parts";
import type { DomainRow } from "./identity-screen";
import { Listed } from "./listed";

export type DomainsScreenProps = { apiBase?: string; canChange: boolean };

export function DomainsScreen(props: DomainsScreenProps) {
  const api = useDirectoryApi(props.apiBase);
  const domains = useLoad(() => api<{ items: DomainRow[] }>("/org/domains").then((body) => body.items), []);
  const [domain, setDomain] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function act(work: () => Promise<unknown>) {
    setProblems([]);
    setPending(true);
    try {
      await work();
      domains.reload();
      return true;
    } catch (error) {
      setProblems(messagesOf(error));
      return false;
    } finally {
      setPending(false);
    }
  }

  return (
    <Card data-testid="domains-screen">
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">Domains</CardTitle>
        <CardDescription>
          Prove the organization owns its email domains, so its identity provider can manage people with them.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-4">
        <Problems title="That didn't work" items={problems} />
        <form
          className="flex max-w-xl items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void act(() => api("/org/domains", { json: { domain } })).then((ok) => ok && setDomain(""));
          }}
        >
          <Field className="flex-1">
            <FieldLabel htmlFor="domain-name">Domain</FieldLabel>
            <Input
              id="domain-name"
              required
              placeholder="example.com"
              value={domain}
              disabled={!props.canChange}
              onChange={(event) => setDomain(event.target.value)}
            />
          </Field>
          <Button type="submit" disabled={!props.canChange || pending}>
            Add domain
          </Button>
        </form>
        <Listed
          loaded={domains}
          loading="Loading the domains"
          empty={<Nothing title="No domains yet">Add a domain, then create the DNS record it shows.</Nothing>}
        >
          {(items) => (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Domain</TableHead>
                  <TableHead>DNS TXT record</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <TableRow key={row.domain} data-domain={row.domain}>
                    <TableCell>
                      <div className="flex items-center gap-2 font-medium">
                        {row.domain}
                        {row.verifiedAt ? (
                          <Badge variant="secondary">Verified</Badge>
                        ) : (
                          <Badge variant="outline">Not verified</Badge>
                        )}
                        {row.ssoRequired ? <Badge>Single sign-on required</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      {row.verifiedAt ? (
                        <span className="text-muted-foreground text-xs">Verified {row.verifiedAt.slice(0, 10)}</span>
                      ) : (
                        <div className="flex flex-col gap-1 text-xs" data-testid="txt-record">
                          <span>
                            Name: <code className="break-all">{row.record.name}</code>
                          </span>
                          <span>
                            Value: <code className="break-all">{row.record.value}</code>
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        {row.verifiedAt ? null : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!props.canChange || pending}
                            onClick={() =>
                              void act(() =>
                                api(`/org/domains/${encodeURIComponent(row.domain)}/verify`, { method: "POST" }),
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
                          disabled={pending}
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
        </Listed>
      </CardContent>
    </Card>
  );
}
