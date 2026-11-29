/**
 * Recommended node-postgres pool settings (docs/database.md, "Connections"; code review 2026-11-11, P1 #14). Plain
 * options and a listener, so this entry point still doesn't import "pg" itself.
 */

/** The pool settings a console should start from. Each can be overridden. */
export type CorePlatformPoolOptions = {
  connectionString: string;
  /** Connections per process. Lambda and other serverless runtimes: 1, behind RDS Proxy (docs/database.md). */
  max: number;
  /** How long a request waits for a connection before failing, rather than waiting forever when the pool is busy. */
  connectionTimeoutMillis: number;
  /** How long an unused connection stays open. */
  idleTimeoutMillis: number;
  /** Postgres cancels a statement that runs longer. The platform's own queries, exports included, stay well under. */
  statement_timeout: number;
  /** Postgres ends a session left idle inside a transaction this long, releasing its locks. */
  idle_in_transaction_session_timeout: number;
};

export function corePlatformPoolOptions(
  connectionString: string,
  overrides: Partial<Omit<CorePlatformPoolOptions, "connectionString">> = {},
): CorePlatformPoolOptions {
  if (process.env.NODE_ENV === "production" && !warnedAboutEncryption && !("ssl" in overrides)) {
    const problem = unencryptedConnection(connectionString);
    if (problem) {
      warnedAboutEncryption = true;
      console.warn(`[core-platform] database: ${problem}`);
    }
  }
  return {
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 60_000,
    idle_in_transaction_session_timeout: 60_000,
    ...overrides,
  };
}

let warnedAboutEncryption = false;

/**
 * Why a connection to this database wouldn't be encrypted, or null when it would be, or when it stays on one host or
 * a private network name. Sessions, password hashes and every access record cross this connection, so on any other
 * network it needs TLS that checks the server's certificate (docs/database.md, section 3).
 */
export function unencryptedConnection(connectionString: string): string | null {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // A socket, this machine, or a single-label name such as a compose service: the traffic doesn't leave the host's
  // own network.
  if (host === "" || host === "localhost" || host === "::1" || /^127\./.test(host) || !host.includes(".")) return null;
  const mode = url.searchParams.get("sslmode");
  if (url.searchParams.get("ssl") === "true" || mode === "require" || mode === "verify-ca" || mode === "verify-full") {
    return null;
  }
  return `DATABASE_URL names ${host} with no sslmode, so the connection isn't encrypted and the server isn't checked. Add sslmode=verify-full (docs/database.md, section 3).`;
}

/** What watchPool needs of a pool: node-postgres's Pool has it. */
export type ErrorEmitter = { on(event: "error", listener: (error: Error) => void): unknown };

/**
 * Handles errors on idle connections, such as a database failover or a terminated backend. node-postgres emits them
 * on the pool, and without a listener Node ends the process. The pool replaces the connection on its own.
 */
export function watchPool<Pool extends ErrorEmitter>(
  pool: Pool,
  log: (message: string) => void = (message) => console.error(message),
): Pool {
  pool.on("error", (error) =>
    log(`[core-platform] an idle database connection failed and will be replaced: ${error.message}`),
  );
  return pool;
}
