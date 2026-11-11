/**
 * The simulated AWS provider (FR-025, research R16): every connect, check and use runs without AWS, for development
 * and tests. Role names decide the answer, and the simulator can change a role's answer later:
 *
 * - `missing-*`, `untrusted-*` and `wrong-id-*` are refused, as AWS refuses them;
 * - `offline-*` can't be reached;
 * - `partial-*` connects, but lacks the first permission each module declares;
 * - `nocheck-*` connects, but refuses the permission check;
 * - `region-off-*` connects, with the default region turned off;
 * - any other name connects.
 *
 * Production builds refuse it unless CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1, and accounts it connects are labeled.
 */
import "server-only";

import type { CloudCheckWarning } from "../../../db/schema/cloud";
import { parseRoleArn } from "./aws-policies";
import { awsTemplate } from "./aws-template";
import {
  type CloudProvider,
  CloudSetupError,
  type ProviderImplementation,
  REFUSED_REASON,
  registerProvider,
  UNREACHABLE_REASON,
} from "./provider";
import { randomBytes } from "node:crypto";

export type SimulatedBehavior =
  | { kind: "ok"; missing?: string[] | undefined }
  | { kind: "refused" }
  | { kind: "unreachable" }
  | { kind: "wrong-account"; accountId: string };

export type CloudSimulator = {
  /** Changes how a role answers from now on. */
  setRole(roleArn: string, behavior: SimulatedBehavior): void;
  reset(): void;
  /** How many times temporary access was issued, for tests of reuse. */
  readonly assumeCount: number;
  /** The last request for temporary access, without credentials. */
  readonly lastAssume: {
    roleArn: string;
    regions: string[] | null;
    sessionName: string;
    sourceIdentity: string;
  } | null;
};

const SIMULATED_PRINCIPAL = "arn:aws:iam::000000000000:role/avrik-simulated-console";

export function simulatedAwsProvider(): CloudProvider & { simulator: CloudSimulator } {
  if (process.env.NODE_ENV === "production" && process.env.CORE_PLATFORM_ALLOW_SIMULATED_CLOUD !== "1") {
    throw new CloudSetupError(
      "the simulated provider is for development and tests. Set CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1 to use it in a production build for testing.",
    );
  }
  const overrides = new Map<string, SimulatedBehavior>();
  let assumeCount = 0;
  let lastAssume: CloudSimulator["lastAssume"] = null;

  const behaviorOf = (roleArn: string): SimulatedBehavior & { name: string } => {
    const parsed = parseRoleArn(roleArn, "aws");
    const name = parsed?.name ?? "";
    const override = overrides.get(roleArn);
    if (override) return { ...override, name };
    if (/^(missing|untrusted|wrong-id)-/.test(name)) return { kind: "refused", name };
    if (name.startsWith("offline-")) return { kind: "unreachable", name };
    return { kind: "ok", name };
  };
  const failure = (kind: "refused" | "unreachable") =>
    ({ outcome: kind, reason: kind === "refused" ? REFUSED_REASON : UNREACHABLE_REASON }) as const;

  const implementation: ProviderImplementation = {
    id: "aws",
    simulated: true,
    partition: "aws",
    principalArn: SIMULATED_PRINCIPAL,
    oneClick: false,
    consoleRegion: "us-east-1",
    template: (modules) => awsTemplate({ principalArn: SIMULATED_PRINCIPAL, modules }),
    async publishTemplate() {
      throw new Error("The simulated provider doesn't publish templates.");
    },
    async verify({ roleArn, defaultRegion }) {
      const behavior = behaviorOf(roleArn);
      if (behavior.kind === "refused" || behavior.kind === "unreachable") return failure(behavior.kind);
      const accountId =
        behavior.kind === "wrong-account" ? behavior.accountId : (parseRoleArn(roleArn, "aws")?.accountId ?? "");
      const warnings: CloudCheckWarning[] =
        defaultRegion && behavior.name.startsWith("region-off-")
          ? [
              {
                module: null,
                kind: "region_disabled",
                region: defaultRegion,
                message: `The default region ${defaultRegion} is turned off in this AWS account.`,
              },
            ]
          : [];
      return { outcome: "ok", accountId, warnings };
    },
    async checkPermissions({ roleArn, permissions }) {
      const behavior = behaviorOf(roleArn);
      if (behavior.kind !== "ok" && behavior.kind !== "wrong-account") return [];
      if (behavior.name.startsWith("nocheck-")) {
        return [
          {
            module: null,
            kind: "unchecked",
            message: "This role doesn't let the platform check its permissions, so they couldn't be checked.",
          },
        ];
      }
      const missing = new Set(
        behavior.kind === "ok" && behavior.missing
          ? behavior.missing
          : behavior.name.startsWith("partial-")
            ? permissions.map((entry) => entry.actions[0]).filter((action): action is string => Boolean(action))
            : [],
      );
      return permissions.flatMap((entry) =>
        entry.actions
          .filter((action) => missing.has(action))
          .map((action) => ({
            module: entry.module,
            kind: "missing_permission" as const,
            action,
            message: `The role doesn't allow ${action}.`,
          })),
      );
    },
    async assume({ roleArn, durationSeconds, regions, sessionName, sourceIdentity }) {
      const behavior = behaviorOf(roleArn);
      if (behavior.kind === "refused" || behavior.kind === "unreachable") return failure(behavior.kind);
      assumeCount++;
      lastAssume = { roleArn, regions, sessionName, sourceIdentity };
      const random = () => randomBytes(12).toString("hex");
      return {
        outcome: "ok",
        accessKeyId: `SIMULATED${random().slice(0, 11).toUpperCase()}`,
        secretAccessKey: `simulated-secret-${random()}`,
        sessionToken: `simulated-session-${random()}${random()}`,
        expiresAt: new Date(Date.now() + durationSeconds * 1000),
      };
    },
  };

  const simulator: CloudSimulator = {
    setRole(roleArn, behavior) {
      overrides.set(roleArn, behavior);
    },
    reset() {
      overrides.clear();
      assumeCount = 0;
      lastAssume = null;
    },
    get assumeCount() {
      return assumeCount;
    },
    get lastAssume() {
      return lastAssume;
    },
  };
  const handle = { id: "aws" as const, simulated: true, simulator };
  registerProvider(handle, implementation);
  return handle;
}
