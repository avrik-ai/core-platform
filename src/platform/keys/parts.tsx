"use client";

/** Pieces shared by the service account screens: status badges and refusal messages. */
import { Badge } from "../../ui/index";
import { DirectoryError, messagesOf } from "../directory/api";
import type { KeyStatus, ServiceAccount } from "./types";

type Variant = "default" | "secondary" | "outline" | "destructive";

const ACCOUNT: Record<ServiceAccount["status"], { label: string; variant: Variant }> = {
  active: { label: "Active", variant: "secondary" },
  disabled: { label: "Disabled", variant: "outline" },
};

export function AccountStatusBadge({ status }: { status: ServiceAccount["status"] }) {
  const shown = ACCOUNT[status];
  return <Badge variant={shown.variant}>{shown.label}</Badge>;
}

const KEY: Record<KeyStatus, { label: string; variant: Variant }> = {
  active: { label: "Active", variant: "secondary" },
  expiring: { label: "Expiring soon", variant: "default" },
  overlap: { label: "Rotated, still working", variant: "default" },
  expired: { label: "Expired", variant: "outline" },
  revoked: { label: "Revoked", variant: "outline" },
  unusable: { label: "Unusable: App removed", variant: "destructive" },
};

export function KeyStatusBadge({ status }: { status: KeyStatus }) {
  const shown = KEY[status];
  return <Badge variant={shown.variant}>{shown.label}</Badge>;
}

/**
 * A refusal's messages. An escalation names the access the service account holds that the admin doesn't, in feature
 * 004's wording, as the server writes it.
 */
export function refusalOf(error: unknown): string[] {
  if (error instanceof DirectoryError && error.body.error === "escalation") return [error.message];
  return messagesOf(error);
}

export const isStale = (error: unknown) => error instanceof DirectoryError && error.body.error === "stale";
