"use client";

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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@avrik-ai/core-platform/ui";
import { cn } from "cn";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";

import { PreviewMarker } from "../../../../_components/preview-marker";
import { usePreviewState } from "../../../../_components/use-preview-state";
import { type MockUser, mockUsers, ROLES, STATUSES, TEAMS, type UserStatus } from "../../../../_data/users";

const toOptions = (values: readonly string[]) => values.map((value) => ({ label: value, value }));

const STATUS_CLASSES: Record<UserStatus, string> = {
  Active: "bg-success text-success-foreground",
  Invited: "bg-warning text-warning-foreground",
  Suspended: "",
};

function StatusBadge({ status }: { status: UserStatus }) {
  return (
    <Badge variant={status === "Suspended" ? "destructive" : "default"} className={cn(STATUS_CLASSES[status])}>
      {status}
    </Badge>
  );
}

function RowActions({ user }: { user: MockUser }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${user.email}`}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem>View</DropdownMenuItem>
          <DropdownMenuItem>Edit</DropdownMenuItem>
          <DropdownMenuItem variant="destructive">Deactivate</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const columns: DataTableColumn<MockUser>[] = [
  { id: "name", header: "Name", accessor: (user) => user.name, sortable: true },
  { id: "email", header: "Email", accessor: (user) => user.email, sortable: true },
  { id: "role", header: "Role", accessor: (user) => user.role, filter: { options: toOptions(ROLES) } },
  { id: "team", header: "Team", accessor: (user) => user.team, filter: { options: toOptions(TEAMS) } },
  {
    id: "status",
    header: "Status",
    accessor: (user) => user.status,
    cell: (user) => <StatusBadge status={user.status} />,
    filter: { options: toOptions(STATUSES) },
  },
  { id: "lastActiveAt", header: "Last active", accessor: (user) => user.lastActiveAt, sortable: true },
];

/** Ported from the upstream template's Users screen, using DataTable for compact rows and mock data only. */
export function Users() {
  const state = usePreviewState();
  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Users</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Manage your organization members and their access.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          <PreviewMarker showStates />
          <Button size="sm" disabled>
            <PlusIcon data-icon="inline-start" />
            Add user
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          caption="Users"
          columns={columns}
          getRowId={(user) => user.id}
          rows={state === "normal" ? mockUsers : []}
          selectable
          rowActions={(user) => <RowActions user={user} />}
          emptyMessage="No users match this view."
          {...(state === "loading" ? { status: "loading" as const } : {})}
          {...(state === "error"
            ? { status: "error" as const, errorMessage: "Users could not be loaded.", onRetry: () => undefined }
            : {})}
        />
      </CardContent>
    </Card>
  );
}
