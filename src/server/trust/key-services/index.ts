/**
 * Cloud key services that hold the installation key, and backends' secrets, wrapped (docs/security.md). Each one
 * encrypts and decrypts a short framed secret with a key that never leaves the service. Adapters load their SDK only
 * when they're used, so an installation that chooses none installs none.
 */
import "server-only";

import type { KeyService } from "./common";
import { KeyServiceError } from "./common";

export {
  KEY_SERVICE_IDS,
  type KeyService,
  KeyServiceError,
  type KeyServiceId,
  loadOptional,
  transientStatus,
} from "./common";

export type KeyServiceResolver = (id: string) => Promise<KeyService>;
type Environment = Record<string, string | undefined>;

const cache = new Map<string, Promise<KeyService>>();

/** The key service `id`, configured from the environment, created once per process. */
export function loadKeyService(id: string, env: Environment = process.env): Promise<KeyService> {
  let service = cache.get(id);
  if (!service) {
    service = createKeyService(id, env);
    cache.set(id, service);
    service.catch(() => cache.delete(id));
  }
  return service;
}

async function createKeyService(id: string, env: Environment): Promise<KeyService> {
  switch (id) {
    case "aws-kms":
      return (await import("./aws-kms")).awsKms();
    case "gcp-kms":
      return (await import("./gcp-kms")).gcpKms();
    case "azure-key-vault":
      return (await import("./azure-key-vault")).azureKeyVault();
    case "vault-transit":
      return (await import("./vault-transit")).vaultTransit(env);
    default:
      throw new KeyServiceError(`"${id}" isn't a key service core-platform supports`, false);
  }
}
