"use client";

/**
 * Admin › Organization › Org tenant (feature 007, FR-033, contracts/shell.md): the org's details and Org Owners. Org
 * Owners also get feature 005's ownership transfer and deletion, on Admin › General. Modeled on the template's settings
 * pages.
 */
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../ui/index";
import { useLoad } from "../authz/api";
import { LoadError, Loading } from "../directory/parts";
import { type OrgTenant, useSecurityApi } from "./api";

export type OrgTenantScreenProps = { apiBase?: string; paths?: { general?: string } };

export function OrgTenantScreen(props: OrgTenantScreenProps = {}) {
  const api = useSecurityApi(props.apiBase);
  const tenant = useLoad(() => api<OrgTenant>("/org/tenant"), []);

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
    </div>
  );
}
