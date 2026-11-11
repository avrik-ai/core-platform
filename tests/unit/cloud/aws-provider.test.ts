// @vitest-environment node
/**
 * awsProvider over fake SDK clients (006 task T011, research R5, R7, R9, R15): each call's parameters, and how AWS's
 * errors map to "refused" and "couldn't be reached". Nothing here calls AWS.
 */
import { describe, expect, it } from "vitest";

import { awsProvider } from "../../../src/server/cloud/providers/aws.ts";
import { implementationOf } from "../../../src/server/cloud/providers/provider.ts";

type Sent = { client: string; region: string; credentials: unknown; name: string; input: Record<string, unknown> };

const principalArn = "arn:aws:iam::444444444444:role/console";
const roleArn = "arn:aws:iam::111111111111:role/avrik-access";
const externalId = "avrik-abcdefghijklmnopqrstuvwxyz";
const credentials = {
  AccessKeyId: "ASIAEXAMPLEEXAMPLE12",
  SecretAccessKey: "secret",
  SessionToken: "token",
  Expiration: new Date("2030-01-01T00:00:00Z"),
};

function fakeAws(answer: (call: Sent) => unknown) {
  const sent: Sent[] = [];
  const client = (name: string) => (config: { region: string; credentials?: unknown }) => ({
    async send(command: unknown) {
      const { name: commandName, input } = command as { name: string; input: Record<string, unknown> };
      const call = { client: name, region: config.region, credentials: config.credentials, name: commandName, input };
      sent.push(call);
      const result = answer(call);
      if (result instanceof Error) throw result;
      return result;
    },
  });
  return { sent, clients: { sts: client("sts"), iam: client("iam"), s3: client("s3") } };
}

const awsError = (name: string, status?: number) =>
  Object.assign(new Error(name), { name, ...(status ? { $metadata: { httpStatusCode: status } } : {}) });

describe("awsProvider", () => {
  it("checks its own options", () => {
    expect(() => awsProvider({ principalArn: "arn:aws:sts::1:assumed-role/x/y" })).toThrow(/IAM role or user/);
    expect(() => awsProvider({ principalArn, partition: "aws-cn" })).toThrow(/partition/);
    expect(() => awsProvider({ principalArn, templates: { bucket: "b", region: "Europe" } })).toThrow(/region/);
    expect(implementationOf(awsProvider({ principalArn })).oneClick).toBe(false);
    expect(
      implementationOf(awsProvider({ principalArn, templates: { bucket: "b", region: "eu-west-1" } })).oneClick,
    ).toBe(true);
  });

  it("verifies by assuming the role with the external ID, then asking which account it reached", async () => {
    const aws = fakeAws((call) =>
      call.name === "AssumeRole" ? { Credentials: credentials } : { Account: "111111111111" },
    );
    const provider = implementationOf(awsProvider({ principalArn, clients: aws.clients }));
    expect(await provider.verify({ roleArn, externalId, defaultRegion: "eu-west-1" })).toEqual({
      outcome: "ok",
      accountId: "111111111111",
      warnings: [],
    });
    expect(aws.sent.map((call) => `${call.client}:${call.name}:${call.region}`)).toEqual([
      "sts:AssumeRole:us-east-1",
      "sts:GetCallerIdentity:us-east-1",
      "sts:GetCallerIdentity:eu-west-1",
    ]);
    expect(aws.sent[0]?.input).toEqual({
      RoleArn: roleArn,
      ExternalId: externalId,
      RoleSessionName: "avrik-platform-check",
      DurationSeconds: 900,
    });
    expect(aws.sent[1]?.credentials).toEqual({
      accessKeyId: "ASIAEXAMPLEEXAMPLE12",
      secretAccessKey: "secret",
      sessionToken: "token",
    });
  });

  it("warns when only the default region doesn't answer", async () => {
    const aws = fakeAws((call) => {
      if (call.name === "AssumeRole") return { Credentials: credentials };
      if (call.region === "ap-east-1") return awsError("InvalidClientTokenId", 403);
      return { Account: "111111111111" };
    });
    const provider = implementationOf(awsProvider({ principalArn, clients: aws.clients }));
    expect(await provider.verify({ roleArn, externalId, defaultRegion: "ap-east-1" })).toMatchObject({
      outcome: "ok",
      warnings: [{ kind: "region_disabled", region: "ap-east-1" }],
    });
  });

  it("maps AWS's refusals and outages", async () => {
    const verify = async (error: Error) =>
      implementationOf(awsProvider({ principalArn, clients: fakeAws(() => error).clients })).verify({
        roleArn,
        externalId,
        defaultRegion: null,
      });
    expect((await verify(awsError("AccessDenied", 403))).outcome).toBe("refused");
    expect((await verify(awsError("Whatever", 403))).outcome).toBe("refused");
    expect((await verify(awsError("Throttling", 400))).outcome).toBe("unreachable");
    expect((await verify(awsError("InternalFailure", 500))).outcome).toBe("unreachable");
    expect((await verify(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).outcome).toBe(
      "unreachable",
    );
  });

  it("simulates the role's own policies in batches, reporting what isn't allowed", async () => {
    const actions = Array.from({ length: 150 }, (_, index) => `ec2:Action${index}`);
    const aws = fakeAws((call) => {
      if (call.name === "AssumeRole") return { Credentials: credentials };
      const names = call.input.ActionNames as string[];
      return {
        EvaluationResults: names.map((name) => ({
          EvalActionName: name,
          EvalDecision: name === "ec2:Action3" ? "explicitDeny" : name === "ec2:Action120" ? "implicitDeny" : "allowed",
        })),
      };
    });
    const provider = implementationOf(awsProvider({ principalArn, clients: aws.clients }));
    const warnings = await provider.checkPermissions({
      roleArn,
      externalId,
      permissions: [{ module: "demo", actions }],
    });
    expect(warnings.map((warning) => warning.action)).toEqual(["ec2:Action3", "ec2:Action120"]);
    const simulations = aws.sent.filter((call) => call.client === "iam");
    expect(simulations.map((call) => (call.input.ActionNames as string[]).length)).toEqual([100, 50]);
    expect(simulations[0]?.input.PolicySourceArn).toBe(roleArn);
  });

  it("reports a refused simulation as unchecked", async () => {
    const aws = fakeAws((call) =>
      call.name === "AssumeRole" ? { Credentials: credentials } : awsError("AccessDenied", 403),
    );
    const provider = implementationOf(awsProvider({ principalArn, clients: aws.clients }));
    expect(
      await provider.checkPermissions({
        roleArn,
        externalId,
        permissions: [{ module: "demo", actions: ["s3:GetObject"] }],
      }),
    ).toEqual([expect.objectContaining({ kind: "unchecked" })]);
  });

  it("issues temporary access with the session policy, session name and source identity", async () => {
    const aws = fakeAws(() => ({ Credentials: credentials }));
    const provider = implementationOf(awsProvider({ principalArn, clients: aws.clients }));
    const result = await provider.assume({
      roleArn,
      externalId,
      durationSeconds: 1800,
      regions: ["eu-west-1"],
      sessionName: "avrik-demo-abc",
      sourceIdentity: "u-abc",
    });
    expect(result).toEqual({
      outcome: "ok",
      accessKeyId: "ASIAEXAMPLEEXAMPLE12",
      secretAccessKey: "secret",
      sessionToken: "token",
      expiresAt: credentials.Expiration,
    });
    const input = aws.sent[0]?.input ?? {};
    expect(input).toMatchObject({ DurationSeconds: 1800, RoleSessionName: "avrik-demo-abc", SourceIdentity: "u-abc" });
    expect(JSON.parse(String(input.Policy)).Statement[1].Condition.StringNotEquals["aws:RequestedRegion"]).toEqual([
      "eu-west-1",
    ]);
  });

  it("retries without a source identity for roles that don't allow one", async () => {
    const aws = fakeAws((call) =>
      call.input.SourceIdentity ? awsError("AccessDenied", 403) : { Credentials: credentials },
    );
    const provider = implementationOf(awsProvider({ principalArn, clients: aws.clients }));
    const result = await provider.assume({
      roleArn,
      externalId,
      durationSeconds: 900,
      regions: null,
      sessionName: "s",
      sourceIdentity: "u-abc",
    });
    expect(result.outcome).toBe("ok");
    expect(aws.sent).toHaveLength(2);
    expect(aws.sent[1]?.input.SourceIdentity).toBeUndefined();
    expect(aws.sent[1]?.input.Policy).toBeUndefined();
  });

  it("publishes each template once, named by its hash", async () => {
    const aws = fakeAws((call) => (call.name === "HeadObject" ? awsError("NotFound", 404) : {}));
    const provider = implementationOf(
      awsProvider({
        principalArn,
        clients: aws.clients,
        templates: { bucket: "templates", region: "eu-west-1", prefix: "avrik/" },
      }),
    );
    const template = provider.template([]);
    const url = await provider.publishTemplate(template);
    expect(url).toBe(`https://templates.s3.eu-west-1.amazonaws.com/avrik/${template.sha256}.json`);
    await provider.publishTemplate(template);
    expect(aws.sent.map((call) => call.name)).toEqual(["HeadObject", "PutObject"]);
    expect(aws.sent[1]?.input).toMatchObject({
      Bucket: "templates",
      Key: `avrik/${template.sha256}.json`,
      Body: template.body,
    });
  });
});
