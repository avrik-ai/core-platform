/**
 * AWS identifiers and policies for feature 006 (research R4, R5, R9): role and principal ARNs, regions, external IDs,
 * the session policy that limits regions, and the names AWS shows in the customer's CloudTrail.
 */
import "server-only";

import { CLOUD_REGION_PATTERN } from "../../../db/schema/constants";
import { randomBytes } from "node:crypto";

export const AWS_PARTITIONS = ["aws", "aws-us-gov", "aws-cn"] as const;
export type AwsPartition = (typeof AWS_PARTITIONS)[number];

const ROLE_ARN = /^arn:(aws|aws-us-gov|aws-cn):iam::(\d{12}):role\/((?:[\w+=,.@-]+\/)*)([\w+=,.@-]{1,64})$/;
const PRINCIPAL_ARN = /^arn:(aws|aws-us-gov|aws-cn):iam::(\d{12}):(role|user)\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]{1,64}$/;

export type RoleArn = { arn: string; partition: AwsPartition; accountId: string; name: string };

/** A role ARN in the given partition, or null. Users, assumed-role sessions and other partitions are refused. */
export function parseRoleArn(value: string, partition: AwsPartition): RoleArn | null {
  const arn = value.trim();
  if (arn.length > 2048) return null;
  const match = ROLE_ARN.exec(arn);
  if (!match || match[1] !== partition) return null;
  return { arn, partition, accountId: match[2] as string, name: match[4] as string };
}

/** The installation's own identity: an IAM role or user ARN (research R2). */
export function parsePrincipalArn(value: string): { partition: AwsPartition; accountId: string } | null {
  const match = PRINCIPAL_ARN.exec(value.trim());
  if (!match) return null;
  return { partition: match[1] as AwsPartition, accountId: match[2] as string };
}

export const isRegion = (value: string) => new RegExp(CLOUD_REGION_PATTERN).test(value);
export const isAccountNumber = (value: string) => /^\d{12}$/.test(value);

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** RFC 4648 base32, lowercase, without padding. */
function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** A new external ID: "avrik-" and 26 base32 characters from 16 random bytes (research R4). */
export function newExternalId(): string {
  return `avrik-${base32(randomBytes(16))}`;
}

export const EXTERNAL_ID_PATTERN = /^avrik-[a-z2-7]{26}$/;

/**
 * Services AWS serves from one global endpoint, which a region rule would otherwise block (AWS's documented "deny
 * access to AWS based on the requested Region" example, trimmed to fit the session policy size limit).
 */
const GLOBAL_SERVICES = [
  "budgets:*",
  "ce:*",
  "cloudfront:*",
  "ec2:DescribeRegions",
  "globalaccelerator:*",
  "health:*",
  "iam:*",
  "organizations:*",
  "pricing:*",
  "route53:*",
  "route53domains:*",
  "s3:ListAllMyBuckets",
  "shield:*",
  "sts:*",
  "support:*",
  "trustedadvisor:*",
  "waf:*",
  "wafv2:*",
];

/** A session policy that allows the role's own permissions only in these regions, or null when not limited. */
export function regionSessionPolicy(regions: string[] | null): string | null {
  if (!regions || regions.length === 0) return null;
  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      { Effect: "Allow", Action: "*", Resource: "*" },
      {
        Effect: "Deny",
        NotAction: GLOBAL_SERVICES,
        Resource: "*",
        Condition: { StringNotEquals: { "aws:RequestedRegion": [...new Set(regions)].sort() } },
      },
    ],
  });
}

const sanitize = (value: string) => value.replace(/[^\w+=,.@-]/g, "");

/** What the customer's CloudTrail shows as the session: the module and who asked (research R9). */
export function sessionName(moduleId: string, principalId: string): string {
  return `avrik-${sanitize(moduleId).slice(0, 30)}-${sanitize(principalId.replaceAll("-", "")).slice(0, 12)}`.slice(
    0,
    64,
  );
}

/** The caller, as AWS's SourceIdentity: "u-<user id>" or "s-<service account id>". */
export function sourceIdentityOf(principal: { type: "user" | "service_account"; id: string }): string {
  return `${principal.type === "user" ? "u" : "s"}-${sanitize(principal.id)}`.slice(0, 64);
}

/** The region used to reach a partition's global services. */
export function homeRegion(partition: AwsPartition): string {
  return partition === "aws-us-gov" ? "us-gov-west-1" : partition === "aws-cn" ? "cn-north-1" : "us-east-1";
}
