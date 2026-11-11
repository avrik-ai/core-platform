"use client";

import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldError,
  FieldLabel,
  Input,
  Spinner,
} from "../../ui/index";

export function TextField({
  id,
  label,
  error,
  ...input
}: { id: string; label: string; error?: string } & ComponentProps<typeof Input>) {
  return (
    <Field className="gap-1.5" data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} aria-invalid={Boolean(error)} {...input} />
      {error && <FieldError>{error}</FieldError>}
    </Field>
  );
}

export function SubmitButton({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <Button type="submit" className="w-full" disabled={pending} aria-busy={pending}>
      {pending && <Spinner data-icon="inline-start" />}
      {children}
    </Button>
  );
}

export function ErrorAlert({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

export function SuccessAlert({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Alert role="status">
      <AlertTitle>{title}</AlertTitle>
      {children && <AlertDescription>{children}</AlertDescription>}
    </Alert>
  );
}

/** Says why the person landed here when their current org just stopped being reachable (feature 005, FR-025). */
export function OrgUnavailableNotice() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(new URLSearchParams(window.location.search).get("notice") === "org-unavailable");
  }, []);
  if (!shown) return null;
  return (
    <SuccessAlert title="You no longer have access to that organization">
      An administrator removed or suspended your membership, or the organization is being deleted.
    </SuccessAlert>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="text-foreground underline underline-offset-4" href={href}>
      {children}
    </a>
  );
}
