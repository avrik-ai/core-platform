// @vitest-environment node
/** The connection template and one-click links (006 task T008, research R5, R15). */
import { describe, expect, it } from "vitest";

import { awsTemplate, quickCreateUrl, setupInstructions } from "../../../src/server/cloud/providers/aws-template.ts";

const principalArn = "arn:aws:iam::444444444444:role/console";
const demo = {
  id: "demo",
  label: "Demo",
  permissions: [
    {
      actions: ["cloudformation:DescribeStacks", "cloudformation:CreateStack"],
      label: "Deploy stacks",
      description: "Create and read stacks.",
    },
    { actions: ["s3:GetObject"], resources: ["arn:aws:s3:::demo/*"], label: "Read files", description: "Read." },
  ],
};

describe("the connection template", () => {
  it("creates one role that trusts the installation only with the external ID", () => {
    const template = JSON.parse(awsTemplate({ principalArn, modules: [demo] }).body);
    expect(Object.keys(template.Parameters)).toEqual(["ExternalId", "RoleName"]);
    const role = template.Resources.AccessRole;
    expect(role.Type).toBe("AWS::IAM::Role");
    expect(role.Properties.AssumeRolePolicyDocument.Statement).toEqual([
      {
        Sid: "AvrikConsole",
        Effect: "Allow",
        Principal: { AWS: principalArn },
        Action: ["sts:AssumeRole", "sts:SetSourceIdentity"],
        Condition: { StringEquals: { "sts:ExternalId": { Ref: "ExternalId" } } },
      },
    ]);
    expect(template.Outputs.RoleArn.Value).toEqual({ "Fn::GetAtt": ["AccessRole", "Arn"] });
  });

  it("lets the platform check only the role itself, and grants exactly the chosen modules' permissions", () => {
    const template = JSON.parse(awsTemplate({ principalArn, modules: [demo] }).body);
    const [platform, module] = template.Resources.AccessRole.Properties.Policies;
    expect(platform.PolicyDocument.Statement).toEqual([
      {
        Sid: "PlatformCheck",
        Effect: "Allow",
        Action: "iam:SimulatePrincipalPolicy",
        Resource: { "Fn::Sub": "arn:${AWS::Partition}:iam::${AWS::AccountId}:role/${RoleName}" },
      },
    ]);
    expect(module.PolicyName).toBe("avrik-demo");
    expect(module.PolicyDocument.Statement).toEqual([
      {
        Sid: "demo1",
        Effect: "Allow",
        Action: ["cloudformation:CreateStack", "cloudformation:DescribeStacks"],
        Resource: "*",
      },
      { Sid: "demo2", Effect: "Allow", Action: ["s3:GetObject"], Resource: ["arn:aws:s3:::demo/*"] },
    ]);
    const without = JSON.parse(awsTemplate({ principalArn, modules: [] }).body);
    expect(without.Resources.AccessRole.Properties.Policies).toHaveLength(1);
  });

  it("is identical for the same input, with a stable hash and plain-language grants", () => {
    const first = awsTemplate({ principalArn, modules: [demo] });
    const second = awsTemplate({ principalArn, modules: [{ ...demo }] });
    expect(second.body).toBe(first.body);
    expect(second.sha256).toBe(first.sha256);
    expect(first.fileName).toBe(`avrik-access-${first.sha256.slice(0, 12)}.json`);
    expect(awsTemplate({ principalArn, modules: [] }).sha256).not.toBe(first.sha256);
    expect(first.grants.map((grant) => grant.module)).toEqual([null, "demo", "demo"]);
    expect(first.grants[1]?.label).toBe("Demo: Deploy stacks");
  });
});

describe("one-click links", () => {
  it("opens quick-create with the template, stack name and external ID", () => {
    const url = new URL(
      quickCreateUrl({
        partition: "aws",
        region: "eu-west-1",
        templateUrl: "https://bucket.s3.eu-west-1.amazonaws.com/t/abc.json",
        stackName: "avrik-prod",
        externalId: "avrik-abcdefghijklmnopqrstuvwxyz",
      }),
    );
    expect(url.host).toBe("eu-west-1.console.aws.amazon.com");
    expect(url.searchParams.get("region")).toBe("eu-west-1");
    const fragment = new URLSearchParams(url.hash.split("?")[1]);
    expect(url.hash.startsWith("#/stacks/quickcreate?")).toBe(true);
    expect(fragment.get("templateURL")).toBe("https://bucket.s3.eu-west-1.amazonaws.com/t/abc.json");
    expect(fragment.get("stackName")).toBe("avrik-prod");
    expect(fragment.get("param_ExternalId")).toBe("avrik-abcdefghijklmnopqrstuvwxyz");
  });

  it("explains the download route when there's no link", () => {
    expect(setupInstructions(false)[0]).toMatch(/Upload a template file/);
    expect(setupInstructions(true)[0]).toMatch(/one-click link/);
  });
});
