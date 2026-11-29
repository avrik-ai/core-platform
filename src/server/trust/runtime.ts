/**
 * What a process holds to protect platform data: its key provider and, once loaded, the keyring. The provider is
 * asked once; after that no request depends on it being reachable.
 */
import "server-only";

import { environmentKeys, type KeyProvider } from "./keys";
import { KeyCache } from "./seal";

export type TrustOptions = {
  /** Where the installation key comes from. Defaults to `CORE_PLATFORM_MASTER_KEY` or its file. */
  keys?: KeyProvider;
  /**
   * How long what the console publishes for backends stays good, in seconds: 300 by default, 60 to 3600. Backends deny
   * once it passes with no newer one, so it bounds how long a backend acts on what it last read (docs/authz.md).
   */
  publishExpirySeconds?: number;
  /**
   * The lowest key version whose seals and statements are accepted, once a rotation has left nothing sealed on the
   * versions below it. Defaults to `CORE_PLATFORM_SEAL_MIN_VERSION`, or 1. The older keys stay in the keyring for the
   * audit log's earlier segments and for passwords (docs/security.md, "Rotating the key").
   */
  minSealVersion?: number;
  /**
   * The product's own place for heads, the signed records of what the database holds that let a new instance notice
   * a database put back from an older copy (docs/security.md, section 5): called with one JSON line each time. They
   * also go to the log, and to `CORE_PLATFORM_ANCHOR_FILE` when it's set.
   */
  anchor?: (line: string) => Promise<void> | void;
};

/** `CORE_PLATFORM_SEAL_MIN_VERSION` as a number, or undefined when it isn't set. */
export function minSealVersionFromEnvironment(
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const value = env.CORE_PLATFORM_SEAL_MIN_VERSION?.trim();
  if (!value) return undefined;
  if (!/^[1-9][0-9]{0,5}$/.test(value)) {
    throw new Error("core-platform: CORE_PLATFORM_SEAL_MIN_VERSION must be a key version, such as 2");
  }
  return Number(value);
}

export type TrustRuntime = {
  readonly provider: KeyProvider;
  /** The keyring, loaded on first use and kept in memory. */
  keys(): Promise<KeyCache>;
};

export function createTrustRuntime(options: TrustOptions = {}): TrustRuntime {
  const provider = options.keys ?? environmentKeys();
  let loading: Promise<KeyCache> | undefined;
  return {
    provider,
    keys() {
      loading ??= provider.load().then(
        (keyring) =>
          new KeyCache(keyring, { minSealVersion: options.minSealVersion ?? minSealVersionFromEnvironment() }),
        (error: unknown) => {
          // A failed load is tried again on the next use, so a key that was briefly unreadable at startup isn't fatal.
          loading = undefined;
          throw error;
        },
      );
      return loading;
    },
  };
}

let defaultRuntime: TrustRuntime | undefined;

/** The process's runtime with the default provider, for code that isn't given one. */
export function defaultTrustRuntime(): TrustRuntime {
  defaultRuntime ??= createTrustRuntime();
  return defaultRuntime;
}
