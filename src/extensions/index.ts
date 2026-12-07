/**
 * `@avrik-ai/core-platform/extensions`: the extension API without the console (feature 012,
 * specs/012-editions-extension-points/contracts/extensions.md). `defineExtension` and `extensionServices` are here for
 * an extension's one-off commands, such as its migrate command, which build services with no console and are bundled
 * on their own: this entry reaches no React, Next.js or screens. `./server` exports the same, beside the console.
 */
import "server-only";

export {
  type ProvisioningApi,
  type ProvisioningAudit,
  ProvisioningError,
} from "../server/directory/provisioning";
export { defineExtension } from "../server/extensions/define-extension";
export { ExtensionDeclarationError, ExtensionServiceError, SecretUnreadableError } from "../server/extensions/errors";
export { extensionServices } from "../server/extensions/services";
export type {
  Extension,
  ExtensionActionDeclaration,
  ExtensionActor,
  ExtensionAuthorization,
  ExtensionDeclaration,
  ExtensionServices,
  VerifiedRecords,
} from "../server/extensions/types";
export type { JsonWebKeySet } from "../server/license/keys";
export {
  ExtensionTablesError,
  sealExtensionTables,
  sealedTableFingerprint,
} from "../server/trust/extension-tables";
export type { SealedTableDefinition, SealScope } from "../server/trust/registry";
export { sealedTableTriggersSql } from "../server/trust/triggers";
