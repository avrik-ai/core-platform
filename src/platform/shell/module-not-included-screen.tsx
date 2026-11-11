"use client";

/**
 * "Not included in your org's plan" (feature 007, FR-015): a module the org isn't entitled to. An entitlement state,
 * not an authorization denial (constitution Principle VI). Feature 009 replaces it with its upgrade screen.
 */
import { PackageIcon } from "lucide-react";

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../../ui/index";

export function ModuleNotIncludedScreen(props: { module: string; label: string; admins?: { name: string }[] }) {
  const admins = (props.admins ?? []).slice(0, 5).map((admin) => admin.name);
  return (
    <Empty data-testid="module-not-included" data-module={props.module}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PackageIcon />
        </EmptyMedia>
        <EmptyTitle>{props.label} isn't included in your org's plan</EmptyTitle>
        <EmptyDescription>
          {admins.length > 0
            ? `Ask ${admins.join(", ")} about adding ${props.label}.`
            : `Ask your org's admins about adding ${props.label}.`}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
