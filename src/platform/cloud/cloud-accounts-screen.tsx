"use client";

import { useState } from "react";

/**
 * Admin › Cloud Settings › Cloud accounts (006 US1, US2, US4; FR-008): the accounts the person may see and unfinished
 * connections, connecting, and each account's details. Modeled on the template's users table. The list is checked on
 * the server; managing follows what the server says the person may do.
 */
import { PlusIcon } from "lucide-react";

import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { allPages, DirectoryError, messagesOf, useDirectoryApi } from "../directory/api";
import { ListCapNote } from "../directory/list-cap-note";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import { AccountSheet } from "./account-sheet";
import { ConnectSheet, type ConnectStart } from "./connect-sheet";
import { StatusBadge } from "./parts";
import {
  type AppOption,
  type CloudAccount,
  type CloudAccountList,
  type CloudConnection,
  type CloudConnectionSetup,
  type CloudSetup,
  formatTime,
  OUTCOME_LABELS,
  scopeLabel,
} from "./types";

export type CloudAccountsScreenProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
  /** Where CloudSetupScreen is mounted. Default "/admin/cloud/setup". */
  setupHref?: string;
};

const NOT_AVAILABLE = "not-available";

export function CloudAccountsScreen(props: CloudAccountsScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const list = useLoad(
    () =>
      allPages<CloudAccountList>(api, "/cloud/accounts").catch((error: unknown) => {
        // A 404 is "no access here", the same as a missing page (constitution Principle II); it's shown as such.
        if (error instanceof DirectoryError && error.body.status === 404) throw new Error(NOT_AVAILABLE);
        throw error;
      }),
    [],
  );
  const canManage = list.data?.canManage === true;
  const apps = useLoad(
    () =>
      canManage
        ? allPages<{ items: AppOption[]; next: string | null }>(api, "/apps").then((body) => body.items)
        : Promise.resolve([] as AppOption[]),
    [canManage],
  );
  const setup = useLoad(() => (canManage ? api<CloudSetup>("/cloud/setup") : Promise.resolve(null)), [canManage]);
  const modules = new Map((setup.data?.modules ?? []).map((module) => [module.id, module.label]));
  const [connecting, setConnecting] = useState<{ resume?: CloudConnectionSetup; start?: ConnectStart } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const notFound = list.status === "error" && list.error === NOT_AVAILABLE;

  async function act(connection: CloudConnection, action: "continue" | "restart" | "delete") {
    setProblems([]);
    try {
      if (action === "delete") {
        await api(`/cloud/connections/${connection.id}`, { method: "DELETE" });
        list.reload();
        return;
      }
      const resume =
        action === "restart"
          ? await api<CloudConnectionSetup>(`/cloud/connections/${connection.id}/restart`, { json: {} })
          : await api<CloudConnectionSetup>(`/cloud/connections/${connection.id}`);
      if (action === "restart") list.reload();
      setConnecting({ resume });
    } catch (error) {
      setProblems(messagesOf(error));
    }
  }

  const columns: DataTableColumn<CloudAccount>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (account) => account.name,
      cell: (account) => (
        <span className="flex items-center gap-2">
          <button
            type="button"
            className="font-medium underline-offset-4 hover:underline"
            onClick={() => setSelected(account.id)}
          >
            {account.name}
          </button>
          {account.simulated ? <Badge variant="outline">Simulated</Badge> : null}
        </span>
      ),
      sortable: true,
      hideable: false,
    },
    {
      id: "provider",
      header: "Provider",
      accessor: (account) => account.provider.toUpperCase(),
      filter: { options: [{ label: "AWS", value: "AWS" }] },
    },
    { id: "account", header: "Account", accessor: (account) => account.providerAccountId, numeric: true },
    { id: "scope", header: "Available to", accessor: (account) => scopeLabel(account.scope) },
    {
      id: "status",
      header: "Status",
      accessor: (account) => account.status,
      cell: (account) => (
        <span className="flex flex-col gap-0.5">
          <StatusBadge status={account.status} />
          {account.status === "error" && account.statusReason ? (
            <span className="text-muted-foreground max-w-56 truncate text-xs" title={account.statusReason}>
              {account.statusReason}
            </span>
          ) : null}
        </span>
      ),
      filter: {
        options: [
          { label: "Connected", value: "connected" },
          { label: "Error", value: "error" },
          { label: "Disconnected", value: "disconnected" },
        ],
      },
    },
    {
      id: "checked",
      header: "Last check",
      accessor: (account) => account.lastCheck?.at ?? "",
      cell: (account) =>
        account.lastCheck ? (
          <span className="flex flex-col gap-0.5">
            <span>{OUTCOME_LABELS[account.lastCheck.outcome]}</span>
            <span className="text-muted-foreground text-xs tabular-nums">{formatTime(account.lastCheck.at)}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">Never</span>
        ),
      sortable: true,
    },
    { id: "used", header: "Last used", accessor: (account) => formatTime(account.lastUsedAt) },
  ];

  const pendingColumns: DataTableColumn<CloudConnection>[] = [
    { id: "name", header: "Name", accessor: (connection) => connection.name, hideable: false },
    { id: "scope", header: "Available to", accessor: (connection) => scopeLabel(connection.scope) },
    {
      id: "status",
      header: "Status",
      accessor: (connection) => connection.status,
      cell: (connection) => <StatusBadge status={connection.status} />,
    },
    {
      id: "expires",
      header: "Expires",
      accessor: (connection) => connection.expiresAt,
      cell: (connection) => <span className="tabular-nums">{formatTime(connection.expiresAt)}</span>,
    },
    {
      id: "error",
      header: "Last problem",
      accessor: (connection) => connection.lastError?.message ?? "",
      cell: (connection) =>
        connection.lastError ? (
          <span className="text-muted-foreground max-w-56 truncate text-xs" title={connection.lastError.message}>
            {connection.lastError.message}
          </span>
        ) : (
          <span className="text-muted-foreground">None</span>
        ),
    },
  ];

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Cloud accounts</CardTitle>
        <CardDescription className="max-w-md leading-snug">
          Cloud accounts the console's products can work in. They reach each account only through a role you control.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {canManage ? (
            <>
              <Button size="sm" variant="outline" asChild>
                <a href={props.setupHref ?? "/admin/cloud/setup"}>Connection setup</a>
              </Button>
              <Button size="sm" onClick={() => setConnecting({})} disabled={apps.status !== "ready"}>
                <PlusIcon data-icon="inline-start" />
                Connect an account
              </Button>
            </>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {list.status === "loading" && !list.data ? <Loading label="Loading cloud accounts" /> : null}
        {notFound ? (
          <Nothing title="Not available">You don't have access to cloud accounts in this org.</Nothing>
        ) : null}
        {list.status === "error" && !notFound ? <LoadError message={list.error ?? ""} onRetry={list.reload} /> : null}
        <Problems title="That couldn't be done" items={problems} />
        {list.data && list.data.pending.length > 0 ? (
          <section aria-labelledby="cloud-pending" className="flex flex-col gap-2">
            <h2 id="cloud-pending" className="text-sm font-medium">
              Unfinished connections
            </h2>
            <DataTable
              caption="Unfinished connections"
              columns={pendingColumns}
              getRowId={(connection) => connection.id}
              rows={list.data.pending}
              hideSearch
              rowActions={(connection) => (
                <span className="flex gap-1">
                  {connection.status === "expired" ? (
                    <Button size="sm" variant="outline" onClick={() => act(connection, "restart")}>
                      Restart
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => act(connection, "continue")}>
                      Continue setup
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => act(connection, "delete")}>
                    Delete
                  </Button>
                </span>
              )}
            />
          </section>
        ) : null}
        {list.data && list.data.items.length === 0 ? (
          <Nothing title="No cloud accounts yet">
            {canManage
              ? "Connect an AWS account so products can work in it."
              : "Ask a cloud admin to connect an account for your App."}
          </Nothing>
        ) : null}
        {list.data && list.data.items.length > 0 ? (
          <DataTable
            caption="Cloud accounts"
            columns={columns}
            getRowId={(account) => account.id}
            rows={list.data.items}
            emptyMessage="No cloud accounts match."
          />
        ) : null}
        <ListCapNote truncated={list.data?.truncated} what="cloud accounts" />
      </CardContent>
      {connecting ? (
        <ConnectSheet
          open
          onOpenChange={(open) => {
            if (!open) setConnecting(null);
          }}
          apiBase={props.apiBase}
          apps={apps.data ?? []}
          resume={connecting.resume}
          start={connecting.start}
          onChanged={list.reload}
          onConnected={(account) => {
            setConnecting(null);
            list.reload();
            setSelected(account.id);
          }}
        />
      ) : null}
      {selected ? (
        <AccountSheet
          accountId={selected}
          open
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
          apiBase={props.apiBase}
          apps={apps.data ?? []}
          modules={modules}
          onChanged={list.reload}
          onReconnect={(account) => {
            setSelected(null);
            setConnecting({
              start: { name: account.name, expectedAccountId: account.providerAccountId, accountId: account.id },
            });
          }}
        />
      ) : null}
    </Card>
  );
}
