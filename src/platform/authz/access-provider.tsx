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

/**
 * A module's state in the current App (features 007 and 009), only for explaining a control that isn't allowed.
 * `"not-entitled"`, 007's name, is still accepted as `"not-licensed"`.
 */
export type ModuleStates = Record<
  string,
  {
    state: "on" | "off" | "not-licensed" | "locked" | "read-only" | "no-seat" | "over-limit" | "not-entitled";
    label: string;
  }
>;

function moduleReasonFor(module: ModuleStates[string] | undefined): string | null {
  switch (module?.state) {
    case "off":
      return `${module.label} is off in this App.`;
    case "not-licensed":
    case "not-entitled":
      return `${module.label} isn't included in your org's plan.`;
    case "locked":
      return `The ${module.label} license has ended.`;
    case "read-only":
      return `${module.label} is read-only until the license is renewed.`;
    case "no-seat":
      return `You don't have a seat for ${module.label}.`;
    case "over-limit":
      return `${module.label} is over its App limit in this App.`;
    default:
      return null;
  }
}

type AccessValue = { can(action: string): boolean; at: string; modules: ModuleStates };

const AccessContext = createContext<AccessValue>({ can: () => false, at: "", modules: {} });

/**
 * Provides capabilities to the controls below. The console shell also passes the App's module states; a page's own
 * provider inside it inherits them.
 */
export function AccessProvider(props: { capabilities: Capabilities; modules?: ModuleStates; children: ReactNode }) {
  const { capabilities, children } = props;
  const parent = useContext(AccessContext);
  const modules = props.modules ?? parent.modules;
  const value = useMemo<AccessValue>(
    () => ({ can: (action) => capabilities.allowed[action] === true, at: capabilities.at, modules }),
    [capabilities, modules],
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
  const { can, modules } = useAccess();
  if (can(props.action)) return props.children;
  const moduleReason = moduleReasonFor(modules[props.action.slice(0, props.action.indexOf(":"))]);
  const disabled = cloneElement(props.children, { disabled: true, "aria-disabled": true } as { disabled?: boolean });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{disabled}</span>
      </TooltipTrigger>
      <TooltipContent>{props.reason ?? moduleReason ?? "You don't have permission to do this."}</TooltipContent>
    </Tooltip>
  );
}
