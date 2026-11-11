/**
 * The provider interface (research R2). Products and screens never call a provider: the platform's functions do, so a
 * later Azure or GCP adapter adds a provider without changing either. A CloudProvider is an opaque handle; its
 * implementation is looked up here.
 */
import "server-only";

import type { CloudCheckWarning } from "../../../db/schema/cloud";
import type { AwsPartition } from "./aws-policies";
import type { AwsTemplate, ModulePermissions } from "./aws-template";

/** A provider passed to createCorePlatformCloud: awsProvider() or simulatedAwsProvider(). */
export type CloudProvider = { readonly id: "aws"; readonly simulated: boolean };

export type ProviderFailure = { outcome: "refused" | "unreachable"; reason: string };

export type VerifyResult = { outcome: "ok"; accountId: string; warnings: CloudCheckWarning[] } | ProviderFailure;

export type TemporaryCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiresAt: Date;
};

export type ProviderImplementation = {
  id: "aws";
  simulated: boolean;
  partition: AwsPartition;
  principalArn: string;
  /** Whether templates are published, so one-click links can be offered. */
  oneClick: boolean;
  /** The region CloudFormation's console opens in for one-click links. */
  consoleRegion: string;
  template(modules: ModulePermissions[]): AwsTemplate;
  /** Publishes a template and returns its URL. Only when oneClick is true. */
  publishTemplate(template: AwsTemplate): Promise<string>;
  /** Reaches the account through the role and reports which account it is, and whether the default region works. */
  verify(input: { roleArn: string; externalId: string; defaultRegion: string | null }): Promise<VerifyResult>;
  /** Which of these actions the role lacks, as warnings. A refused check is one "unchecked" warning. */
  checkPermissions(input: {
    roleArn: string;
    externalId: string;
    permissions: { module: string; actions: string[] }[];
  }): Promise<CloudCheckWarning[]>;
  assume(input: {
    roleArn: string;
    externalId: string;
    durationSeconds: number;
    regions: string[] | null;
    sessionName: string;
    sourceIdentity: string;
  }): Promise<({ outcome: "ok" } & TemporaryCredentials) | ProviderFailure>;
};

const implementations = new WeakMap<object, ProviderImplementation>();

export function registerProvider(handle: CloudProvider, implementation: ProviderImplementation): CloudProvider {
  implementations.set(handle, implementation);
  return handle;
}

export function implementationOf(handle: CloudProvider): ProviderImplementation {
  const implementation = implementations.get(handle);
  if (!implementation) throw new Error("Pass a provider from awsProvider() or simulatedAwsProvider().");
  return implementation;
}

/** A plain-language reason for AWS's single refusal answer (research R5). */
export const REFUSED_REASON =
  "AWS refused access to this role. Check that the role exists, that its trust policy names this console's AWS identity, and that it requires this connection's external ID.";

export const UNREACHABLE_REASON = "AWS couldn't be reached. Nothing was changed; try again in a few minutes.";

/** Errors in setup: a provider or option the platform can't use. */
export class CloudSetupError extends Error {
  constructor(problem: string) {
    super(`Cloud accounts setup: ${problem}`);
    this.name = "CloudSetupError";
  }
}
