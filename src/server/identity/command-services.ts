/**
 * The extension's services in a one-off command, such as `core-platform scim reconcile`, with no console. The
 * declaration is enough for them, so the command loads no routes, screens or Better Auth plugins.
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import { defineExtension } from "../extensions/define-extension";
import { connectExtensions } from "../extensions/services";
import { trustedDatabase } from "../trust/database";
import { AUTHORIZATION, EXTENSION_ID, VERSION } from "./declaration";
import { connectServices } from "./services";
import { randomBytes } from "node:crypto";

/** Connects the services `services()` returns in this process. Only a command's own process calls it. */
export function connectForCommand(database: CorePlatformDatabase): void {
  connectExtensions({
    db: trustedDatabase(database),
    authz: null,
    // The auth secret only opens stored OIDC client secrets, which no command reads, so commands don't ask for it.
    secret: randomBytes(32).toString("hex"),
    extensions: [
      defineExtension({
        id: EXTENSION_ID,
        version: VERSION,
        authorization: AUTHORIZATION,
        connect: connectServices,
      }),
    ],
  });
}
