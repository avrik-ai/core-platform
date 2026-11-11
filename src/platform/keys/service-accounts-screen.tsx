"use client";

import { useState } from "react";

/**
 * Admin › Organization › Service accounts and API keys (008 US1; FR-001 to FR-013, FR-038): the service accounts the
 * person manages, with search, status and App filters and keyset paging, creating one, and each one's sheet. Modeled
 * on the template's users table with a details sheet (research R20). The list is checked on the server: App-level
 * managers see only their Apps' service accounts.
 */
import { PlusIcon, SearchIcon } from "lucide-react";

import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  NativeSelect,
  NativeSelectOption,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { DirectoryError, query, useDirectoryApi } from "../directory/api";
import { LoadError, Loading, Nothing } from "../directory/parts";
import { CreateServiceAccountSheet } from "./create-sheet";
import { AccountStatusBadge } from "./parts";
import { ServiceAccountSheet, type SheetTab } from "./service-account-sheet";
import { type AppOption, belongsTo, formatTime, type ServiceAccount, type ServiceAccountList } from "./types";

export type ServiceAccountsScreenProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
  /** `apps`: a path template with "{id}", such as "/apps/{id}/settings", to link an App in "Belongs to". */
  paths?: { apps?: string };
};

const MANAGE = "platform:apikey:manage";

type Filters = { search: string; status: string; app: string };

export function ServiceAccountsScreen(props: ServiceAccountsScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<Filters>({ search: "", status: "", app: "" });
  const [extra, setExtra] = useState<ServiceAccount[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const list = useLoad(async () => {
    try {
      const page = await api<ServiceAccountList>(
        `/service-accounts${query({ search: filters.search, status: filters.status, app: filters.app, limit: 50 })}`,
      );
      setExtra([]);
      setNext(page.next);
      return page;
    } catch (error) {
      // Not managing any service accounts here is the same not-found as a missing page (constitution Principle II).
      if (error instanceof DirectoryError && error.body.status === 404) return null;
      throw error;
    }
  }, [filters.search, filters.status, filters.app]);
  const canManageOrg = list.data ? list.data.canManageOrg : undefined;
  // The Apps the person manages service accounts in: every App for org-wide managers, otherwise each one checked.
  const apps = useLoad(async (): Promise<AppOption[]> => {
    if (canManageOrg === undefined) return [];
    const all = (await api<{ items: AppOption[] }>("/apps?limit=100")).items.map(({ id, name }) => ({ id, name }));
    if (canManageOrg) return all;
    const allowed = await Promise.all(
      all.map((app) =>
        api<{ allowed: Record<string, boolean> }>(`/authz/capabilities${query({ actions: MANAGE, app: app.id })}`)
          .then((capabilities) => capabilities.allowed[MANAGE] === true)
          .catch(() => false),
      ),
    );
    return all.filter((_, index) => allowed[index]);
  }, [canManageOrg]);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<{ id: string; tab: SheetTab } | null>(null);
  const rows = [...(list.data?.items ?? []), ...extra];
  const filtered = Boolean(filters.search || filters.status || filters.app);
  const canCreate = canManageOrg === true || (apps.data ?? []).length > 0;

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    try {
      const page = await api<ServiceAccountList>(
        `/service-accounts${query({ search: filters.search, status: filters.status, app: filters.app, limit: 50, cursor: next })}`,
      );
      setExtra((current) => [...current, ...page.items]);
      setNext(page.next);
    } finally {
      setLoadingMore(false);
    }
  }

  const appLink = (account: ServiceAccount) =>
    account.appId && props.paths?.apps ? props.paths.apps.replace("{id}", encodeURIComponent(account.appId)) : null;

  const columns: DataTableColumn<ServiceAccount>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (account) => account.name,
      cell: (account) => (
        <span className="flex min-w-0 flex-col">
          <button
            type="button"
            className="truncate text-start font-medium underline-offset-4 hover:underline"
            onClick={() => setSelected({ id: account.id, tab: "keys" })}
          >
            {account.name}
          </button>
          {account.description ? (
            <span className="text-muted-foreground max-w-72 truncate text-xs" title={account.description}>
              {account.description}
            </span>
          ) : null}
        </span>
      ),
      hideable: false,
    },
    {
      id: "belongs",
      header: "Belongs to",
      accessor: (account) => belongsTo(account),
      cell: (account) => {
        const href = appLink(account);
        return href ? (
          <a className="underline-offset-4 hover:underline" href={href}>
            {belongsTo(account)}
          </a>
        ) : (
          belongsTo(account)
        );
      },
    },
    {
      id: "status",
      header: "Status",
      accessor: (account) => account.status,
      cell: (account) => <AccountStatusBadge status={account.status} />,
    },
    {
      id: "roles",
      header: "Roles",
      accessor: (account) => account.roles.length,
      cell: (account) =>
        account.roles.length === 0 ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <span className="block max-w-64 truncate">{account.roles.map((role) => role.roleName).join(", ")}</span>
        ),
    },
    { id: "keys", header: "Usable keys", accessor: (account) => account.usableKeys, numeric: true },
    {
      id: "used",
      header: "Last used",
      accessor: (account) => account.lastUsedAt ?? "",
      cell: (account) => <span className="tabular-nums">{formatTime(account.lastUsedAt)}</span>,
    },
  ];

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Service accounts and API keys</CardTitle>
        <CardDescription className="max-w-md leading-snug">
          Identities for agents, integrations and pipelines, each with its own roles and keys.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {canCreate ? (
            <Button size="sm" onClick={() => setCreating(true)} disabled={apps.status !== "ready"}>
              <PlusIcon data-icon="inline-start" />
              New service account
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {list.status === "loading" && list.data === undefined ? <Loading label="Loading service accounts" /> : null}
        {list.status === "error" ? <LoadError message={list.error ?? ""} onRetry={list.reload} /> : null}
        {list.data === null ? (
          <Nothing title="Not available">You don't manage service accounts in this org.</Nothing>
        ) : null}
        {list.data && rows.length === 0 && !filtered ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No service accounts yet</EmptyTitle>
              <EmptyDescription>
                Service accounts are for agents, integrations and pipelines. Each one gets its own roles and API keys,
                so nothing runs as a person and you can see and revoke exactly what it uses.
              </EmptyDescription>
            </EmptyHeader>
            {canCreate ? (
              <EmptyContent>
                <Button size="sm" onClick={() => setCreating(true)} disabled={apps.status !== "ready"}>
                  <PlusIcon data-icon="inline-start" />
                  Create a service account
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : null}
        {list.data && (rows.length > 0 || filtered) ? (
          <DataTable
            caption="Service accounts"
            hideSearch
            columns={columns}
            getRowId={(account) => account.id}
            rows={rows}
            pageSizes={[100]}
            emptyMessage="No service accounts match."
            toolbar={
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setFilters((current) => ({ ...current, search: search.trim() }));
                }}
              >
                <InputGroup className="h-7 w-full md:w-64">
                  <InputGroupAddon align="inline-start">
                    <SearchIcon className="size-3.5" />
                  </InputGroupAddon>
                  <InputGroupInput
                    className="h-7"
                    aria-label="Search by name"
                    placeholder="Search by name"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </InputGroup>
                <NativeSelect
                  aria-label="Status"
                  size="sm"
                  value={filters.status}
                  onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}
                >
                  <NativeSelectOption value="">Every status</NativeSelectOption>
                  <NativeSelectOption value="active">Active</NativeSelectOption>
                  <NativeSelectOption value="disabled">Disabled</NativeSelectOption>
                </NativeSelect>
                {(apps.data ?? []).length > 0 ? (
                  <NativeSelect
                    aria-label="App"
                    size="sm"
                    value={filters.app}
                    onChange={(event) => setFilters((current) => ({ ...current, app: event.target.value }))}
                  >
                    <NativeSelectOption value="">{canManageOrg ? "Org and every App" : "Every App"}</NativeSelectOption>
                    {(apps.data ?? []).map((app) => (
                      <NativeSelectOption key={app.id} value={app.id}>
                        {`App ${app.name}`}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ) : null}
              </form>
            }
            rowActions={(account) => (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Open ${account.name}`}
                onClick={() => setSelected({ id: account.id, tab: "keys" })}
              >
                Open
              </Button>
            )}
          />
        ) : null}
        {next ? (
          <div>
            <Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
              Load more
            </Button>
          </div>
        ) : null}
      </CardContent>
      {creating && canManageOrg !== undefined ? (
        <CreateServiceAccountSheet
          canManageOrg={canManageOrg}
          apps={apps.data ?? []}
          apiBase={props.apiBase}
          onOpenChange={(open) => {
            if (!open) setCreating(false);
          }}
          onCreated={(account) => {
            setCreating(false);
            list.reload();
            setSelected({ id: account.id, tab: "keys" });
          }}
        />
      ) : null}
      {selected ? (
        <ServiceAccountSheet
          key={selected.id}
          accountId={selected.id}
          initialTab={selected.tab}
          apps={apps.data ?? []}
          apiBase={props.apiBase}
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
          onChanged={list.reload}
          onRemoved={() => {
            setSelected(null);
            list.reload();
          }}
        />
      ) : null}
    </Card>
  );
}
