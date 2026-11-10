"use client";

/**
 * Client helpers for authorization (contracts/screens-cli-go.md, FR-016). They hold only the yes-or-no decisions the
 * server computed with access.capabilities(), never rules or policies, and they never replace the server's check
 * (constitution Principle II): hiding a button is a convenience.
 */
import { cloneElement, createContext, type ReactElement, type ReactNode, useContext, useMemo } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/index";

/** What access.capabilities() returns: serializable, booleans only. */
export type Capabilities = { at: string; allowed: Record<string, boolean> };

type AccessValue = { can(action: string): boolean; at: string };

const AccessContext = createContext<AccessValue>({ can: () => false, at: "" });

export function AccessProvider(props: { capabilities: Capabilities; children: ReactNode }) {
  const { capabilities, children } = props;
  const value = useMemo<AccessValue>(
    () => ({ can: (action) => capabilities.allowed[action] === true, at: capabilities.at }),
    [capabilities],
  );
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

/** The current capabilities. An action that isn't in the map counts as not allowed. */
export function useAccess(): AccessValue {
  return useContext(AccessContext);
}

/** Renders children when allowed; otherwise `fallback`, or nothing. */
export function Can(props: { action: string; fallback?: ReactNode; children: ReactNode }) {
  const { can } = useAccess();
  return <>{can(props.action) ? props.children : (props.fallback ?? null)}</>;
}

/** Like Can, but renders the child disabled, with an explanation, when not allowed. */
export function Gate(props: { action: string; reason?: string; children: ReactElement<{ disabled?: boolean }> }) {
  const { can } = useAccess();
  if (can(props.action)) return props.children;
  const disabled = cloneElement(props.children, { disabled: true, "aria-disabled": true } as { disabled?: boolean });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{disabled}</span>
      </TooltipTrigger>
      <TooltipContent>{props.reason ?? "You don't have permission to do this."}</TooltipContent>
    </Tooltip>
  );
}
