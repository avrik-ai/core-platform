"use client";

/**
 * The org's SCIM tokens: a new token for the identity provider, shown once with the SCIM base URL, and each token with
 * Replace token and Revoke. Without a license that allows changes, where a product licenses the feature, creating and
 * replacing are disabled while revoking still works.
 */
import { useState } from "react";

import {
  Badge,
  Button,
  Field,
  FieldDescription,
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
import { ShowOnceSecret } from "../shared/show-once-secret";
import { Listed } from "./listed";

export type ScimTokenRow = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export function ScimTokens(props: { apiBase?: string; canChange: boolean }) {
  const api = useDirectoryApi(props.apiBase);
  const tokens = useLoad(() => api<{ items: ScimTokenRow[] }>("/org/scim/tokens").then((body) => body.items), []);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ token: string; baseUrl: string } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function act(work: () => Promise<unknown>) {
    setProblems([]);
    setPending(true);
    try {
      await work();
      tokens.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Problems title="That didn't work" items={problems} />
      <form
        className="flex max-w-xl items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            setCreated(await api<{ token: string; baseUrl: string }>("/org/scim/tokens", { json: { name } }));
            setName("");
          });
        }}
      >
        <Field className="flex-1">
          <FieldLabel htmlFor="scim-name">New token for</FieldLabel>
          <Input
            id="scim-name"
            required
            placeholder="Okta"
            value={name}
            disabled={!props.canChange}
            onChange={(event) => setName(event.target.value)}
          />
          <FieldDescription>SCIM provisions only people in the organization's verified domains.</FieldDescription>
        </Field>
        <Button type="submit" disabled={!props.canChange || pending}>
          Create token
        </Button>
      </form>
      {created ? (
        <ShowOnceSecret secret={created.token} label="the token" testId="scim-token" secretTestId="scim-token-value">
          <span className="text-muted-foreground text-xs break-all">SCIM base URL: {created.baseUrl}</span>
        </ShowOnceSecret>
      ) : null}
      <Listed
        loaded={tokens}
        loading="Loading the SCIM tokens"
        empty={<Nothing title="No SCIM tokens">Create one for your identity provider's provisioning.</Nothing>}
      >
        {(items) => (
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
              {items.map((row) => (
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
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Replace the token of ${row.name}`}
                          disabled={!props.canChange || pending}
                          onClick={() =>
                            void act(async () => {
                              setCreated(
                                await api<{ token: string; baseUrl: string }>(
                                  `/org/scim/tokens/${encodeURIComponent(row.id)}/replace`,
                                  { method: "POST" },
                                ),
                              );
                            })
                          }
                        >
                          Replace token
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Revoke ${row.name}`}
                          disabled={pending}
                          onClick={() =>
                            void act(() => api(`/org/scim/tokens/${encodeURIComponent(row.id)}`, { method: "DELETE" }))
                          }
                        >
                          Revoke
                        </Button>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Listed>
    </>
  );
}
