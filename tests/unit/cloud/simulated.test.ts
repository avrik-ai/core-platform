// @vitest-environment node
/** The simulated provider (006 task T010, research R16): answers by role name, changeable later, never in production. */
import { afterEach, describe, expect, it, vi } from "vitest";

import { implementationOf } from "../../../src/server/cloud/providers/provider.ts";
import { simulatedAwsProvider } from "../../../src/server/cloud/providers/simulated.ts";

const role = (name: string, account = "111111111111") => `arn:aws:iam::${account}:role/${name}`;
const externalId = "avrik-abcdefghijklmnopqrstuvwxyz";
const permissions = [{ module: "demo", actions: ["cloudformation:CreateStack", "cloudformation:DescribeStacks"] }];

describe("simulatedAwsProvider", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers by role name", async () => {
    const provider = implementationOf(simulatedAwsProvider());
    const verify = (name: string, defaultRegion: string | null = null) =>
      provider.verify({ roleArn: role(name), externalId, defaultRegion });
    expect(await verify("avrik-access")).toEqual({ outcome: "ok", accountId: "111111111111", warnings: [] });
    for (const name of ["missing-x", "untrusted-x", "wrong-id-x"]) expect((await verify(name)).outcome).toBe("refused");
    expect((await verify("offline-x")).outcome).toBe("unreachable");
    expect(await verify("region-off-x", "eu-west-1")).toMatchObject({
      outcome: "ok",
      warnings: [{ kind: "region_disabled", region: "eu-west-1" }],
    });
    expect(await provider.checkPermissions({ roleArn: role("partial-x"), externalId, permissions })).toEqual([
      expect.objectContaining({ module: "demo", kind: "missing_permission", action: "cloudformation:CreateStack" }),
    ]);
    expect(await provider.checkPermissions({ roleArn: role("avrik-access"), externalId, permissions })).toEqual([]);
    expect(await provider.checkPermissions({ roleArn: role("nocheck-x"), externalId, permissions })).toEqual([
      expect.objectContaining({ kind: "unchecked" }),
    ]);
  });

  it("changes a role's answer later, and counts temporary access issued", async () => {
    const handle = simulatedAwsProvider();
    const provider = implementationOf(handle);
    const arn = role("avrik-access");
    const assume = () =>
      provider.assume({
        roleArn: arn,
        externalId,
        durationSeconds: 900,
        regions: ["eu-west-1"],
        sessionName: "avrik-demo-x",
        sourceIdentity: "u-x",
      });
    const first = await assume();
    expect(first.outcome).toBe("ok");
    if (first.outcome === "ok") {
      expect(first.accessKeyId).toMatch(/^SIMULATED/);
      expect(first.accessKeyId).not.toMatch(/(AKIA|ASIA)[A-Z0-9]{16}/);
      expect(first.expiresAt.getTime()).toBeGreaterThan(Date.now() + 890_000);
    }
    expect(handle.simulator.assumeCount).toBe(1);
    expect(handle.simulator.lastAssume).toEqual({
      roleArn: arn,
      regions: ["eu-west-1"],
      sessionName: "avrik-demo-x",
      sourceIdentity: "u-x",
    });
    handle.simulator.setRole(arn, { kind: "refused" });
    expect((await assume()).outcome).toBe("refused");
    handle.simulator.setRole(arn, { kind: "wrong-account", accountId: "999999999999" });
    expect(await provider.verify({ roleArn: arn, externalId, defaultRegion: null })).toMatchObject({
      accountId: "999999999999",
    });
    handle.simulator.setRole(arn, { kind: "ok", missing: ["cloudformation:DescribeStacks"] });
    expect(await provider.checkPermissions({ roleArn: arn, externalId, permissions })).toEqual([
      expect.objectContaining({ action: "cloudformation:DescribeStacks" }),
    ]);
    handle.simulator.reset();
    expect(handle.simulator.assumeCount).toBe(0);
    expect((await assume()).outcome).toBe("ok");
  });

  it("refuses production builds unless the operator opts in for testing", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => simulatedAwsProvider()).toThrow(/CORE_PLATFORM_ALLOW_SIMULATED_CLOUD/);
    vi.stubEnv("CORE_PLATFORM_ALLOW_SIMULATED_CLOUD", "1");
    expect(simulatedAwsProvider().simulated).toBe(true);
  });
});
