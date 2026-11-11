"use client";

import { type ReactNode, useEffect, useState } from "react";

/**
 * The show-once panel for a new secret (feature 008, research R20): the secret, a copy button with a "Copied" state,
 * and the warning that it won't be shown again. Shared by personal tokens, SCIM tokens and service account keys.
 */
import { CheckIcon, CopyIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle, Button } from "../../ui/index";

export function ShowOnceSecret(props: {
  secret: string;
  /** What the secret is, for the copy button's name: "the token", "the key". */
  label: string;
  /** Defaults to "Copy it now". */
  title?: string;
  /** On the panel. */
  testId?: string;
  /** On the secret itself. */
  secretTestId?: string;
  /** More about the secret, below it, such as where to use it. */
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  // A new secret (after a rotation) starts uncopied.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the secret changes.
  useEffect(() => setCopied("no"), [props.secret]);

  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("No clipboard");
      await navigator.clipboard.writeText(props.secret);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <Alert role="status" data-testid={props.testId}>
      <AlertTitle>{props.title ?? "Copy it now"}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>It won't be shown again.</span>
        <span className="flex w-full items-center gap-2">
          <code
            className="bg-muted text-foreground min-w-0 flex-1 rounded-md px-2 py-1 font-mono text-xs break-all"
            data-testid={props.secretTestId}
          >
            {props.secret}
          </code>
          <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
            {copied === "yes" ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
            {copied === "yes" ? "Copied" : "Copy"}
            <span className="sr-only">{` ${props.label}`}</span>
          </Button>
        </span>
        {copied === "failed" ? (
          <span className="text-xs">Your browser didn't allow copying. Select it and copy it yourself.</span>
        ) : null}
        {props.children}
      </AlertDescription>
    </Alert>
  );
}
