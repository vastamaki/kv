export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The Postgres error behind a Drizzle error, if there is one. */
export function postgresError(error: unknown): { code: string; constraint?: string } | undefined {
  for (let e = error; e instanceof Error; e = e.cause) {
    // Bun puts the SQLSTATE in errno; code is its own ERR_POSTGRES_* name
    const { errno, constraint } = e as Error & { errno?: unknown; constraint?: string };
    if (typeof errno === "string") return { code: errno, constraint };
  }
}

/** Whether the connection is gone or no longer leads to the primary, so a new one may help. */
export function isConnectionLost(error: unknown) {
  const code = postgresError(error)?.code;
  if (code) return /^(08|57P)/.test(code) || code === "25006";
  for (let e = error; e instanceof Error; e = e.cause) {
    // Bun's own errors: closed, refused or timed out connections
    if (String((e as Error & { code?: unknown }).code).startsWith("ERR_POSTGRES_CONNECTION")) return true;
  }
  return false;
}

/** Whether trying again later may help. */
export function isUnavailable(error: unknown) {
  if (isConnectionLost(error)) return true;
  const code = postgresError(error)?.code ?? "";
  // 53: out of connections, memory or disk. Then: statement timeout, lock timeout, deadlock.
  return code.startsWith("53") || ["57014", "55P03", "40P01"].includes(code);
}
