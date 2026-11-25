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
};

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
        (keyring) => new KeyCache(keyring),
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
