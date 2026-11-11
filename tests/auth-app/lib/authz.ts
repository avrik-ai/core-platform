import "server-only";

import { createCorePlatformAuthz, createCorePlatformDirectory } from "@avrik/core-platform/server";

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
