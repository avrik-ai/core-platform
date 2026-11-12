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
