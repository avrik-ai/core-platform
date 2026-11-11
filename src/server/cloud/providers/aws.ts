/**
 * awsProvider (research R2, R5, R7, R9, R15): reaches customer accounts through the role each connection set up, with
 * the installation's own AWS identity from the SDK's default credential chain. The SDK clients are optional peers,
 * loaded on first use, so products without cloud accounts never load or install them.
 */
import "server-only";

import type { CloudCheckWarning } from "../../../db/schema/cloud";
import { type AwsPartition, homeRegion, isRegion, parsePrincipalArn, regionSessionPolicy } from "./aws-policies";
import { awsTemplate, s3TemplateUrl } from "./aws-template";
import {
  type CloudProvider,
  CloudSetupError,
  type ProviderFailure,
  type ProviderImplementation,
  REFUSED_REASON,
  registerProvider,
  UNREACHABLE_REASON,
} from "./provider";

/** Anything with an SDK v3 client's `send`. */
export type AwsClient = { send(command: unknown): Promise<unknown> };

type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string };

type ClientConfig = { region: string; credentials?: Credentials };

type StsModule = {
  STSClient: new (config: ClientConfig) => AwsClient;
  AssumeRoleCommand: new (input: unknown) => unknown;
  GetCallerIdentityCommand: new (input: unknown) => unknown;
};
type IamModule = {
  IAMClient: new (config: ClientConfig) => AwsClient;
  SimulatePrincipalPolicyCommand: new (input: unknown) => unknown;
};
type S3Module = {
  S3Client: new (config: ClientConfig) => AwsClient;
  HeadObjectCommand: new (input: unknown) => unknown;
  PutObjectCommand: new (input: unknown) => unknown;
};

export type AwsProviderOptions = {
  /** The IAM role or user customers' roles trust: the installation's own AWS identity. */
  principalArn: string;
  /** "aws" (default), "aws-us-gov" or "aws-cn"; must match principalArn. */
  partition?: AwsPartition | undefined;
  /** Where one-click templates are published (research R15). Without it there's no one-click link. */
  templates?: { bucket: string; region: string; prefix?: string | undefined } | undefined;
  /** Testing only: replace the SDK clients. Each is called with the region and any assumed credentials. */
  clients?:
    | {
        sts?: ((config: ClientConfig) => AwsClient) | undefined;
        iam?: ((config: ClientConfig) => AwsClient) | undefined;
        s3?: ((config: ClientConfig) => AwsClient) | undefined;
      }
    | undefined;
};

/** Held in variables and marked ignored, so bundlers leave them to Node at run time instead of failing the build. */
const STS_PACKAGE = "@aws-sdk/client-sts";
const IAM_PACKAGE = "@aws-sdk/client-iam";
const S3_PACKAGE = "@aws-sdk/client-s3";

const modules = new Map<string, Promise<unknown>>();

async function load<T>(name: string): Promise<T> {
  let pending = modules.get(name);
  if (!pending) {
    pending = import(/* webpackIgnore: true */ /* turbopackIgnore: true */ name);
    modules.set(name, pending);
  }
  try {
    return (await pending) as T;
  } catch (error) {
    modules.delete(name);
    throw new Error(`awsProvider needs ${name} installed (docs/cloud.md).`, { cause: error });
  }
}

/** A command object for an injected client: the input, and the command's name. */
function fakeCommand(name: string) {
  return class {
    readonly name = name;
    constructor(readonly input: unknown) {}
  };
}

type AwsError = { name?: string; code?: string; $metadata?: { httpStatusCode?: number }; message?: string };

const REFUSAL_NAMES = new Set(["AccessDenied", "AccessDeniedException", "InvalidClientTokenId", "ExpiredToken"]);

/** AWS refusals are the same answer whatever the cause (research R5); everything else is "couldn't be reached". */
function failureOf(error: unknown): ProviderFailure {
  const aws = error as AwsError;
  const status = aws.$metadata?.httpStatusCode;
  if (REFUSAL_NAMES.has(aws.name ?? "") || REFUSAL_NAMES.has(aws.code ?? "") || status === 403) {
    return { outcome: "refused", reason: REFUSED_REASON };
  }
  return { outcome: "unreachable", reason: UNREACHABLE_REASON };
}

const VERIFY_SESSION = "avrik-platform-check";

export function awsProvider(options: AwsProviderOptions): CloudProvider {
  const principal = parsePrincipalArn(options.principalArn);
  if (!principal) throw new CloudSetupError("principalArn must be an IAM role or user ARN");
  const partition = options.partition ?? "aws";
  if (principal.partition !== partition) {
    throw new CloudSetupError(`principalArn is in the ${principal.partition} partition, not ${partition}`);
  }
  if (options.templates) {
    if (!options.templates.bucket.trim()) throw new CloudSetupError("templates.bucket is required");
    if (!isRegion(options.templates.region)) throw new CloudSetupError("templates.region must be a region name");
  }
  const home = homeRegion(partition);

  async function sts(config: ClientConfig) {
    if (options.clients?.sts) return { client: options.clients.sts(config), ...stsCommands(true) };
    const module = await load<StsModule>(STS_PACKAGE);
    return { client: new module.STSClient(config), ...stsCommands(false, module) };
  }
  function stsCommands(fake: boolean, module?: StsModule) {
    return {
      AssumeRole: fake ? fakeCommand("AssumeRole") : (module as StsModule).AssumeRoleCommand,
      GetCallerIdentity: fake ? fakeCommand("GetCallerIdentity") : (module as StsModule).GetCallerIdentityCommand,
    };
  }
  async function iam(config: ClientConfig) {
    if (options.clients?.iam) return { client: options.clients.iam(config), Simulate: fakeCommand("Simulate") };
    const module = await load<IamModule>(IAM_PACKAGE);
    return { client: new module.IAMClient(config), Simulate: module.SimulatePrincipalPolicyCommand };
  }
  async function s3(config: ClientConfig) {
    if (options.clients?.s3) {
      return { client: options.clients.s3(config), Head: fakeCommand("HeadObject"), Put: fakeCommand("PutObject") };
    }
    const module = await load<S3Module>(S3_PACKAGE);
    return { client: new module.S3Client(config), Head: module.HeadObjectCommand, Put: module.PutObjectCommand };
  }

  async function assumeRole(input: {
    roleArn: string;
    externalId: string;
    durationSeconds: number;
    sessionName: string;
    sourceIdentity?: string | undefined;
    policy?: string | null | undefined;
  }): Promise<{ credentials: Credentials; expiresAt: Date }> {
    const { client, AssumeRole } = await sts({ region: home });
    const request = (withSource: boolean) =>
      new AssumeRole({
        RoleArn: input.roleArn,
        ExternalId: input.externalId,
        RoleSessionName: input.sessionName,
        DurationSeconds: input.durationSeconds,
        ...(withSource && input.sourceIdentity ? { SourceIdentity: input.sourceIdentity } : {}),
        ...(input.policy ? { Policy: input.policy } : {}),
      });
    let output: { Credentials?: Record<string, unknown> };
    try {
      output = (await client.send(request(true))) as typeof output;
    } catch (error) {
      // A role made by hand may not allow sts:SetSourceIdentity; the session name still names the caller.
      if (!input.sourceIdentity || failureOf(error).outcome !== "refused") throw error;
      output = (await client.send(request(false))) as typeof output;
    }
    const credentials = output.Credentials ?? {};
    const expiration = credentials.Expiration;
    return {
      credentials: {
        accessKeyId: String(credentials.AccessKeyId ?? ""),
        secretAccessKey: String(credentials.SecretAccessKey ?? ""),
        sessionToken: String(credentials.SessionToken ?? ""),
      },
      expiresAt:
        expiration instanceof Date
          ? expiration
          : new Date(expiration ? String(expiration) : Date.now() + input.durationSeconds * 1000),
    };
  }

  const published = new Set<string>();

  const implementation: ProviderImplementation = {
    id: "aws",
    simulated: false,
    partition,
    principalArn: options.principalArn.trim(),
    oneClick: Boolean(options.templates),
    consoleRegion: options.templates?.region ?? home,
    template: (modules) => awsTemplate({ principalArn: options.principalArn.trim(), modules }),
    async publishTemplate(template) {
      const settings = options.templates;
      if (!settings) throw new Error("Templates aren't published in this installation.");
      const prefix = settings.prefix ? `${settings.prefix.replace(/\/+$/, "")}/` : "";
      const key = `${prefix}${template.sha256}.json`;
      const url = s3TemplateUrl(partition, settings.bucket, settings.region, key);
      if (published.has(key)) return url;
      const { client, Head, Put } = await s3({ region: settings.region });
      try {
        await client.send(new Head({ Bucket: settings.bucket, Key: key }));
      } catch {
        await client.send(
          new Put({ Bucket: settings.bucket, Key: key, Body: template.body, ContentType: "application/json" }),
        );
      }
      published.add(key);
      return url;
    },
    async verify({ roleArn, externalId, defaultRegion }) {
      let assumed: Credentials;
      try {
        assumed = (await assumeRole({ roleArn, externalId, durationSeconds: 900, sessionName: VERIFY_SESSION }))
          .credentials;
      } catch (error) {
        return failureOf(error);
      }
      let accountId: string;
      try {
        const { client, GetCallerIdentity } = await sts({ region: home, credentials: assumed });
        const identity = (await client.send(new GetCallerIdentity({}))) as { Account?: string };
        accountId = String(identity.Account ?? "");
      } catch (error) {
        return failureOf(error);
      }
      const warnings: CloudCheckWarning[] = [];
      if (defaultRegion && defaultRegion !== home) {
        // STS answers in every region that's turned on; a call that fails only there means the region is off.
        try {
          const { client, GetCallerIdentity } = await sts({ region: defaultRegion, credentials: assumed });
          await client.send(new GetCallerIdentity({}));
        } catch {
          warnings.push({
            module: null,
            kind: "region_disabled",
            region: defaultRegion,
            message: `The default region ${defaultRegion} didn't answer. It may be turned off in this AWS account.`,
          });
        }
      }
      return { outcome: "ok", accountId, warnings };
    },
    async checkPermissions({ roleArn, externalId, permissions }) {
      const wanted = permissions.flatMap((entry) => entry.actions.map((action) => ({ module: entry.module, action })));
      if (wanted.length === 0) return [];
      const unchecked: CloudCheckWarning[] = [
        {
          module: null,
          kind: "unchecked",
          message: "This role doesn't let the platform check its permissions, so they couldn't be checked.",
        },
      ];
      let assumed: Credentials;
      try {
        assumed = (await assumeRole({ roleArn, externalId, durationSeconds: 900, sessionName: VERIFY_SESSION }))
          .credentials;
      } catch {
        return unchecked;
      }
      const { client, Simulate } = await iam({ region: home, credentials: assumed });
      const decisions = new Map<string, string>();
      const actions = [...new Set(wanted.map((entry) => entry.action))];
      try {
        for (let start = 0; start < actions.length; start += 100) {
          let marker: string | undefined;
          do {
            const output = (await client.send(
              new Simulate({
                PolicySourceArn: roleArn,
                ActionNames: actions.slice(start, start + 100),
                ...(marker ? { Marker: marker } : {}),
              }),
            )) as {
              EvaluationResults?: { EvalActionName?: string; EvalDecision?: string }[];
              IsTruncated?: boolean;
              Marker?: string;
            };
            for (const result of output.EvaluationResults ?? []) {
              if (result.EvalActionName) decisions.set(result.EvalActionName, result.EvalDecision ?? "implicitDeny");
            }
            marker = output.IsTruncated ? output.Marker : undefined;
          } while (marker);
        }
      } catch {
        return unchecked;
      }
      return wanted
        .filter((entry) => decisions.get(entry.action) !== "allowed")
        .map((entry) => ({
          module: entry.module,
          kind: "missing_permission" as const,
          action: entry.action,
          message: `The role doesn't allow ${entry.action}.`,
        }));
    },
    async assume({ roleArn, externalId, durationSeconds, regions, sessionName, sourceIdentity }) {
      try {
        const result = await assumeRole({
          roleArn,
          externalId,
          durationSeconds,
          sessionName,
          sourceIdentity,
          policy: regionSessionPolicy(regions),
        });
        return { outcome: "ok", ...result.credentials, expiresAt: result.expiresAt };
      } catch (error) {
        return failureOf(error);
      }
    },
  };
  const handle = { id: "aws" as const, simulated: false };
  registerProvider(handle, implementation);
  return handle;
}
