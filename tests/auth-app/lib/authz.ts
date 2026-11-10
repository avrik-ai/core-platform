import "server-only";

import { createCorePlatformAuthz } from "@avrik/core-platform/server";

import { auth } from "./auth";
import { demoModule } from "./demo-module";

/** How a product configures authorization (contracts/server-authz.md): the auth object and its modules. */
export const authz = createCorePlatformAuthz(auth, { modules: [demoModule] });
