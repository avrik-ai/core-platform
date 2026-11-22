import "server-only";

import {
  createCorePlatformAudit,
  createCorePlatformAuthz,
  createCorePlatformCloud,
  createCorePlatformDirectory,
  createCorePlatformKeys,
  simulatedAwsProvider,
} from "@avrik-ai/core-platform/server";

import { auth } from "./auth";
import { demoApp, demoModule, paidApp, paidModule } from "./demo-module";

/** How a product configures authorization (004 contracts/server-authz.md): the auth object and its modules. */
export const authz = createCorePlatformAuthz(auth, { modules: [demoModule, paidModule] });

/**
 * Orgs, users, teams and Apps (005 contracts/server-directory.md), created in the same module as authz. Next.js builds
 * each page and route separately, so creating both together means every page that has `authz` has the directory too.
 * Creating orgs from the console is off unless ALLOW_ORG_CREATION=1, as an installation setting would be.
 */
export const directory = createCorePlatformDirectory(authz, {
  modules: [demoApp, paidApp],
  orgs: { allowCreation: process.env.ALLOW_ORG_CREATION === "1" },
});

/**
 * Cloud accounts (006 contracts/server-cloud.md), with the simulated provider so every flow runs without AWS. Production
 * builds need CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1, which the end-to-end tests set.
 */
const simulated = simulatedAwsProvider();
export const cloud = createCorePlatformCloud(directory, { providers: [simulated] });
export const cloudSimulator = simulated.simulator;
// Feature 008: service accounts and keys, and the audit log.
export const keys = createCorePlatformKeys(directory, { paths: { serviceAccounts: "/admin/service-accounts" } });
export const audit = createCorePlatformAudit(directory);
