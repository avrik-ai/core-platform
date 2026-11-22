"use client";

import { useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle, useTheme } from "@avrik-ai/core-platform/ui";

import { evaluatePairs, type PairResult } from "../../src/tools/brand-check/contrast.ts";
import { CONTRAST_PAIRS, TOKEN_NAMES } from "../../src/tools/brand-check/tokens.ts";

function readTokens() {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(TOKEN_NAMES.map((name) => [name.slice(2), style.getPropertyValue(name).trim()]));
}

/** Reports token pairs that fail WCAG 2.2 AA under the selected brand and mode (FR-025). */
export function ContrastReport({ brandId }: { brandId: string | undefined }) {
  const { resolvedTheme } = useTheme();
  const [failures, setFailures] = useState<PairResult[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tokens change with the brand and mode, not with state.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setFailures(evaluatePairs(readTokens(), CONTRAST_PAIRS).filter((result) => !result.passes));
    });
    return () => cancelAnimationFrame(frame);
  }, [brandId, resolvedTheme]);

  if (failures.length === 0) return null;

  return (
    <Alert data-testid="contrast-report" className="mb-4">
      <AlertTitle>This brand fails WCAG 2.2 AA on {failures.length} color pairs</AlertTitle>
      <AlertDescription>
        <ul className="grid gap-x-6 tabular-nums md:grid-cols-2">
          {failures.map((failure) => {
            const pair = `${failure.foreground} on ${failure.background}`;
            return (
              <li key={pair} data-testid="contrast-failure" data-pair={pair}>
                {pair}: {failure.ratio?.toFixed(2)}, needs {failure.minimum}
              </li>
            );
          })}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
