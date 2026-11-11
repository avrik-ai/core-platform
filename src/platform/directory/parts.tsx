"use client";

/** Pieces shared by the directory screens: people cells, status badges and the role picker. */
import { PlusIcon, XIcon } from "lucide-react";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Badge,
  Button,
  Field,
  FieldGroup,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
} from "../../ui/index";

export { LoadError, Loading, Nothing, Problems } from "../authz/parts";

export type RoleOption = { id: string; name: string; scope: "org" | "app" | "app_only"; builtIn: boolean };
export type AppOption = { id: string; name: string };
export type RoleChoice = { roleId: string; appId: string | null };

const initials = (name: string | null, email: string) =>
  (name?.trim() ? name : email)
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

export function PersonCell(props: { name: string | null; email?: string | null; image: string | null }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar className="size-6">
        {props.image ? <AvatarImage src={props.image} alt="" /> : null}
        <AvatarFallback className="text-[10px]">{initials(props.name, props.email ?? "")}</AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col">
        <span className="truncate">{props.name?.trim() ? props.name : props.email}</span>
        {props.name && props.email ? (
          <span className="text-muted-foreground truncate text-xs">{props.email}</span>
        ) : null}
      </div>
    </div>
  );
}

const STATUS: Record<string, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  active: { label: "Active", variant: "secondary" },
  suspended: { label: "Suspended", variant: "outline" },
  invited: { label: "Invited", variant: "default" },
  expired: { label: "Expired", variant: "outline" },
  "email-failed": { label: "Email failed", variant: "destructive" },
};

export function StatusBadge({ status }: { status: string }) {
  const shown = STATUS[status] ?? { label: status, variant: "outline" as const };
  return <Badge variant={shown.variant}>{shown.label}</Badge>;
}

/**
 * A list of roles and where each applies. With `appId` fixed (an App's Members tab), every role is for that App and
 * org-only roles aren't offered.
 */
export function RoleChoices(props: {
  idPrefix: string;
  roles: RoleOption[];
  apps: AppOption[];
  value: RoleChoice[];
  onChange: (value: RoleChoice[]) => void;
  appId?: string;
}) {
  const roles = props.appId ? props.roles.filter((role) => role.scope !== "org") : props.roles;
  const update = (index: number, change: Partial<RoleChoice>) =>
    props.onChange(props.value.map((choice, i) => (i === index ? { ...choice, ...change } : choice)));
  return (
    <FieldGroup className="gap-2">
      {props.value.map((choice, index) => {
        const role = roles.find((candidate) => candidate.id === choice.roleId);
        const key = `${props.idPrefix}-${index}`;
        return (
          <div key={key} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field>
              <FieldLabel htmlFor={`${key}-role`}>Role</FieldLabel>
              <NativeSelect
                id={`${key}-role`}
                value={choice.roleId}
                onChange={(event) => {
                  const next = roles.find((candidate) => candidate.id === event.target.value);
                  update(index, {
                    roleId: event.target.value,
                    appId: props.appId ?? (next?.scope === "org" ? null : (choice.appId ?? props.apps[0]?.id ?? null)),
                  });
                }}
              >
                <NativeSelectOption value="">Choose…</NativeSelectOption>
                {roles.map((option) => (
                  <NativeSelectOption key={option.id} value={option.id}>
                    {option.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${key}-where`}>Where</FieldLabel>
              <NativeSelect
                id={`${key}-where`}
                value={choice.appId ?? ""}
                disabled={Boolean(props.appId) || role?.scope === "org"}
                onChange={(event) => update(index, { appId: event.target.value || null })}
              >
                {!props.appId && role?.scope !== "app_only" ? (
                  <NativeSelectOption value="">The whole org</NativeSelectOption>
                ) : null}
                {props.apps.map((app) => (
                  <NativeSelectOption key={app.id} value={app.id}>{`App ${app.name}`}</NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Remove this role"
              onClick={() => props.onChange(props.value.filter((_, i) => i !== index))}
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => props.onChange([...props.value, { roleId: "", appId: props.appId ?? null }])}
        >
          <PlusIcon data-icon="inline-start" />
          Add a role
        </Button>
      </div>
    </FieldGroup>
  );
}
