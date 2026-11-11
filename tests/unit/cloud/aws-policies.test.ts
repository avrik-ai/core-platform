// @vitest-environment node
/**
 * AWS identifiers and policies (006 task T007, research R4, R5, R9): role ARNs, regions, external IDs, the region
 * session policy, and the names AWS shows in CloudTrail.
 */
import { describe, expect, it } from "vitest";

import {
  EXTERNAL_ID_PATTERN,
  isRegion,
  newExternalId,
  parsePrincipalArn,
  parseRoleArn,
  regionSessionPolicy,
  sessionName,
  sourceIdentityOf,
} from "../../../src/server/cloud/providers/aws-policies.ts";

describe("role ARNs", () => {
  it("reads roles, with paths, in each partition", () => {
    expect(parseRoleArn("arn:aws:iam::111111111111:role/avrik-access", "aws")).toEqual({
      arn: "arn:aws:iam::111111111111:role/avrik-access",
      partition: "aws",
      accountId: "111111111111",
      name: "avrik-access",
    });
    expect(parseRoleArn(" arn:aws:iam::111111111111:role/ops/team/avrik ", "aws")?.name).toBe("avrik");
    expect(parseRoleArn("arn:aws-us-gov:iam::222222222222:role/x", "aws-us-gov")?.accountId).toBe("222222222222");
    expect(parseRoleArn("arn:aws-cn:iam::333333333333:role/x", "aws-cn")?.partition).toBe("aws-cn");
  });

  it("refuses users, sessions, other partitions and malformed strings", () => {
    expect(parseRoleArn("arn:aws:iam::111111111111:user/ada", "aws")).toBeNull();
    expect(parseRoleArn("arn:aws:sts::111111111111:assumed-role/x/session", "aws")).toBeNull();
    expect(parseRoleArn("arn:aws-cn:iam::111111111111:role/x", "aws")).toBeNull();
    expect(parseRoleArn("arn:aws:iam::11111:role/x", "aws")).toBeNull();
    expect(parseRoleArn("avrik-access", "aws")).toBeNull();
    expect(parseRoleArn(`arn:aws:iam::111111111111:role/${"a".repeat(65)}`, "aws")).toBeNull();
    expect(parseRoleArn(`arn:aws:iam::111111111111:role/${"p/".repeat(1100)}x`, "aws")).toBeNull();
  });

  it("reads the installation's role or user", () => {
    expect(parsePrincipalArn("arn:aws:iam::444444444444:role/console")).toEqual({
      partition: "aws",
      accountId: "444444444444",
    });
    expect(parsePrincipalArn("arn:aws:iam::444444444444:user/deploy")?.accountId).toBe("444444444444");
    expect(parsePrincipalArn("arn:aws:sts::444444444444:assumed-role/console/x")).toBeNull();
  });
});

describe("regions and external IDs", () => {
  it("accepts region names only", () => {
    for (const region of ["eu-west-1", "us-gov-west-1", "ap-southeast-4", "cn-north-1"])
      expect(isRegion(region)).toBe(true);
    for (const region of ["Europe", "eu-west", "EU-WEST-1", "eu-west-12", ""]) expect(isRegion(region)).toBe(false);
  });

  it("generates distinct external IDs in AWS's allowed form", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 10_000; index++) {
      const value = newExternalId();
      expect(value).toMatch(EXTERNAL_ID_PATTERN);
      expect(value).toMatch(/^[\w+=,.@:/-]{2,1224}$/);
      seen.add(value);
    }
    expect(seen.size).toBe(10_000);
  });
});

describe("the region session policy", () => {
  it("allows the role's permissions and denies other regions, exempting global services", () => {
    const policy = JSON.parse(regionSessionPolicy(["eu-west-1", "eu-central-1", "eu-west-1"]) as string);
    expect(policy.Statement[0]).toEqual({ Effect: "Allow", Action: "*", Resource: "*" });
    expect(policy.Statement[1].Effect).toBe("Deny");
    expect(policy.Statement[1].NotAction).toEqual(expect.arrayContaining(["iam:*", "sts:*", "organizations:*"]));
    expect(policy.Statement[1].Condition).toEqual({
      StringNotEquals: { "aws:RequestedRegion": ["eu-central-1", "eu-west-1"] },
    });
  });

  it("fits AWS's size limit with 30 regions, and is absent without a limit", () => {
    const regions = Array.from({ length: 30 }, (_, index) => `ap-southeastern${index}-1`);
    expect((regionSessionPolicy(regions) as string).length).toBeLessThanOrEqual(2048);
    expect(regionSessionPolicy(null)).toBeNull();
    expect(regionSessionPolicy([])).toBeNull();
  });
});

describe("CloudTrail names", () => {
  it("names the module and caller within AWS's limits", () => {
    const name = sessionName("cloudops", "01a1c87a-4075-77d1-9c25-d24198609ca0");
    expect(name).toBe("avrik-cloudops-01a1c87a4075");
    expect(name).toMatch(/^[\w+=,.@-]{2,64}$/);
    expect(sessionName("x".repeat(80), "id").length).toBeLessThanOrEqual(64);
    expect(sourceIdentityOf({ type: "user", id: "01a1c87a-4075-77d1-9c25-d24198609ca0" })).toBe(
      "u-01a1c87a-4075-77d1-9c25-d24198609ca0",
    );
    expect(sourceIdentityOf({ type: "service_account", id: "abc" })).toBe("s-abc");
  });
});
