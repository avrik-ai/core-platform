/**
 * The CloudFormation template customers deploy to connect an AWS account (research R5, R15). It creates one role that
 * trusts the installation's identity only with the connection's external ID, lets the platform check the role's own
 * permissions and nothing else, and grants the chosen modules' permissions. The external ID is a parameter, so one
 * template serves every connection with the same modules.
 */
import "server-only";

import type { AwsPartition } from "./aws-policies";
import { createHash } from "node:crypto";

export type ModulePermissions = {
  id: string;
  label: string;
  permissions: { actions: string[]; resources?: string[] | undefined; label: string; description: string }[];
};

export type TemplateGrant = { module: string | null; label: string; description: string; actions: string[] };

export type AwsTemplate = { body: string; fileName: string; sha256: string; grants: TemplateGrant[] };

const PLATFORM_GRANT: TemplateGrant = {
  module: null,
  label: "Check this role's permissions",
  description:
    "Lets the platform ask AWS which of the permissions below this role has, without using any of them. It applies to this role only.",
  actions: ["iam:SimulatePrincipalPolicy"],
};

const sid = (value: string) => value.replace(/[^A-Za-z0-9]/g, "").slice(0, 100) || "Statement";

/** The template for these modules, with stable output for the same input. */
export function awsTemplate(input: { principalArn: string; modules: ModulePermissions[] }): AwsTemplate {
  const modules = [...input.modules].sort((a, b) => a.id.localeCompare(b.id));
  const policies: unknown[] = [
    {
      PolicyName: "avrik-platform-check",
      PolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "PlatformCheck",
            Effect: "Allow",
            Action: "iam:SimulatePrincipalPolicy",
            Resource: { "Fn::Sub": "arn:${AWS::Partition}:iam::${AWS::AccountId}:role/${RoleName}" },
          },
        ],
      },
    },
  ];
  const grants: TemplateGrant[] = [PLATFORM_GRANT];
  for (const module of modules) {
    if (module.permissions.length === 0) continue;
    policies.push({
      PolicyName: `avrik-${module.id}`.slice(0, 128),
      PolicyDocument: {
        Version: "2012-10-17",
        Statement: module.permissions.map((permission, index) => ({
          Sid: sid(`${module.id}${index + 1}`),
          Effect: "Allow",
          Action: [...new Set(permission.actions)].sort(),
          Resource: permission.resources?.length ? permission.resources : "*",
        })),
      },
    });
    for (const permission of module.permissions) {
      grants.push({
        module: module.id,
        label: `${module.label}: ${permission.label}`,
        description: permission.description,
        actions: [...new Set(permission.actions)].sort(),
      });
    }
  }
  const template = {
    AWSTemplateFormatVersion: "2010-09-09",
    Description:
      "Connects this AWS account to an Avrik console. Creates one role that only the console's own AWS identity can use, and only with your connection's external ID.",
    Parameters: {
      ExternalId: {
        Type: "String",
        Description: "Your connection's external ID, shown in the console.",
        AllowedPattern: "avrik-[a-z2-7]{26}",
        MinLength: 32,
        MaxLength: 32,
      },
      RoleName: {
        Type: "String",
        Description: "The role's name.",
        Default: "avrik-access",
        AllowedPattern: "[\\w+=,.@-]{1,64}",
      },
    },
    Resources: {
      AccessRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: { Ref: "RoleName" },
          Description: "Used by an Avrik console. Remove this stack to end its access.",
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: {
            Version: "2012-10-17",
            Statement: [
              {
                Sid: "AvrikConsole",
                Effect: "Allow",
                Principal: { AWS: input.principalArn },
                Action: ["sts:AssumeRole", "sts:SetSourceIdentity"],
                Condition: { StringEquals: { "sts:ExternalId": { Ref: "ExternalId" } } },
              },
            ],
          },
          Policies: policies,
        },
      },
    },
    Outputs: {
      RoleArn: {
        Description: "Paste this into the console to finish connecting.",
        Value: { "Fn::GetAtt": ["AccessRole", "Arn"] },
      },
    },
  };
  const body = `${JSON.stringify(template, null, 2)}\n`;
  const sha256 = createHash("sha256").update(body).digest("hex");
  return { body, fileName: `avrik-access-${sha256.slice(0, 12)}.json`, sha256, grants };
}

function consoleHost(partition: AwsPartition, region: string): string {
  if (partition === "aws-us-gov") return "console.amazonaws-us-gov.com";
  if (partition === "aws-cn") return "console.amazonaws.cn";
  return `${region}.console.aws.amazon.com`;
}

/** CloudFormation's quick-create page with the stack name and external ID filled in (research R15). */
export function quickCreateUrl(input: {
  partition: AwsPartition;
  region: string;
  templateUrl: string;
  stackName: string;
  externalId: string;
}): string {
  const params = new URLSearchParams({
    templateURL: input.templateUrl,
    stackName: input.stackName,
    param_ExternalId: input.externalId,
  });
  return `https://${consoleHost(input.partition, input.region)}/cloudformation/home?region=${encodeURIComponent(input.region)}#/stacks/quickcreate?${params.toString()}`;
}

/** Where a published template is served from. */
export function s3TemplateUrl(partition: AwsPartition, bucket: string, region: string, key: string): string {
  const suffix = partition === "aws-cn" ? "amazonaws.com.cn" : "amazonaws.com";
  return `https://${bucket}.s3.${region}.${suffix}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/** The steps the setup screen shows (FR-002, FR-004). */
export function setupInstructions(oneClick: boolean): string[] {
  return [
    oneClick
      ? "Open the one-click link while signed in to the AWS account you're connecting. It opens CloudFormation with this template and your external ID filled in."
      : "Download the template. In the AWS account you're connecting, open CloudFormation, choose Create stack, then Upload a template file, and choose the downloaded file.",
    "Enter your external ID in the ExternalId field if it isn't filled in, keep the role name or choose your own, and acknowledge that the stack creates an IAM role.",
    "Create the stack and wait until its status is CREATE_COMPLETE.",
    "Open the stack's Outputs tab and copy RoleArn. You can also find it in IAM, under Roles, on the role's summary.",
    "Paste the role ARN here to finish connecting.",
  ];
}
