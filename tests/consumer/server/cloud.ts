/**
 * A product's cloud account setup (006 contracts/server-cloud.md). test-consumer type-checks it with the strict
 * options products use and builds an app whose API route imports it, without @aws-sdk/client-sts, -iam or -s3
 * installed: the AWS clients load only when a connection is checked or used.
 */
import "server-only";

import {
  type Access,
  awsProvider,
  type CloudTemporaryAccess,
  checkCloudAccounts,
  cloudAccess,
  createCorePlatformCloud,
  usableCloudAccounts,
} from "@avrik-ai/core-platform/server";

import { directory } from "./directory";

export const cloud = createCorePlatformCloud(directory, {
  providers: [
    awsProvider({
      principalArn: "arn:aws:iam::123456789012:role/consumer-console",
      templates: { bucket: "consumer-templates", region: "eu-west-1" },
    }),
  ],
  accessDuration: 900,
  paths: { accounts: "/admin/cloud/accounts" },
});

export { directory };

/** What a deploy form offers, and access to the chosen account. */
export async function deployTo(access: Access, accountId: string | undefined): Promise<CloudTemporaryAccess | null> {
  const choices = await usableCloudAccounts(access, { action: "consumer:report:read" });
  const chosen = choices.find((account) => account.id === accountId && account.usable);
  return chosen
    ? cloudAccess(access, { accountId: chosen.id, action: "consumer:report:read", regions: undefined })
    : null;
}

export const nightly = () => checkCloudAccounts(cloud, { olderThanHours: 24 });
