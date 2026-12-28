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
