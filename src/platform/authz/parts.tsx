"use client";

/** Shared pieces of the authorization screens: states, pickers and messages. Theme tokens and ./ui only. */
import type { ReactNode } from "react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  Spinner,
} from "../../ui/index";
import { type Directory, PRINCIPAL_LABELS, type PrincipalRef } from "./api";

export function Loading({ label }: { label: string }) {
  return (
    <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm" role="status">
      <Spinner />
      {label}
    </div>
  );
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Couldn't load this</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function Nothing({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {children ? <EmptyDescription>{children}</EmptyDescription> : null}
      </EmptyHeader>
    </Empty>
  );
}

export function Problems({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <ul className="list-disc pl-4">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

const key = (principal: PrincipalRef) => `${principal.type}:${principal.id}`;

export function PrincipalPicker(props: {
  id: string;
  directory: Directory;
  value: PrincipalRef | null;
  onChange: (value: PrincipalRef | null) => void;
  label?: string;
}) {
  const { directory, value } = props;
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label ?? "Principal"}</FieldLabel>
      <NativeSelect
        id={props.id}
        value={value ? key(value) : ""}
        onChange={(event) => {
          const found = directory.principals.find((principal) => key(principal) === event.target.value);
          props.onChange(found ? { type: found.type, id: found.id } : null);
        }}
      >
        <NativeSelectOption value="">Choose…</NativeSelectOption>
        {directory.principals.map((principal) => (
          <NativeSelectOption key={key(principal)} value={key(principal)}>
            {`${PRINCIPAL_LABELS[principal.type]}: ${principal.label}`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}

export function ScopePicker(props: {
  id: string;
  apps: Directory["apps"];
  value: string | null;
  onChange: (value: string | null) => void;
  allowOrg?: boolean;
  label?: string;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label ?? "Where"}</FieldLabel>
      <NativeSelect
        id={props.id}
        value={props.value ?? ""}
        onChange={(event) => props.onChange(event.target.value || null)}
      >
        {props.allowOrg !== false ? (
          <NativeSelectOption value="">The whole org</NativeSelectOption>
        ) : (
          <NativeSelectOption value="">Choose an App…</NativeSelectOption>
        )}
        {props.apps.map((app) => (
          <NativeSelectOption key={app.id} value={app.id}>{`App ${app.name}`}</NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}
