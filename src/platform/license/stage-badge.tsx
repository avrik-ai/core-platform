"use client";

/**
 * A paid module's license stage as a badge (feature 009). Its own small module, so screens that only show a stage,
 * such as Settings › Organization, don't load License and modules.
 */
import { Badge } from "../../ui/index";
import type { LicenseStageName } from "./api";

export const STAGE_LABELS: Record<LicenseStageName, string> = {
  "not-licensed": "Not licensed",
  active: "Active",
  expiring: "Expiring",
  grace: "Grace period",
  "read-only": "Read-only",
  locked: "Locked",
};

const STAGE_VARIANTS: Record<LicenseStageName, "default" | "secondary" | "destructive" | "outline"> = {
  "not-licensed": "outline",
  active: "default",
  expiring: "secondary",
  grace: "secondary",
  "read-only": "destructive",
  locked: "destructive",
};

export function StageBadge({ stage }: { stage: LicenseStageName }) {
  return (
    <Badge variant={STAGE_VARIANTS[stage]} data-stage={stage}>
      {STAGE_LABELS[stage]}
    </Badge>
  );
}
