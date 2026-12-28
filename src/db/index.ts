import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { env } from "../env";
import { ApiError, isConnectionLost, isUnavailable, postgresError } from "../lib/errors";

// Has Postgres end the connections of a client that vanished without closing
// them. Otherwise they, and any locks they hold, stay for hours.
const dropVanished = {
  tcp_keepalives_idle: 30,
  tcp_keepalives_interval: 10,
  tcp_keepalives_count: 3,
  tcp_user_timeout: 60_000,
  idle_in_transaction_session_timeout: 10_000,
  idle_session_timeout: 120_000, // the pool closes idle ones after 60 s
};

function open() {
  const client = new SQL(env.DATABASE_URL, {
    max: 10,
    connectionTimeout: 3,
    idleTimeout: 60,
    maxLifetime: 1800,
    connection: {
      ...dropVanished,
      // Below the deadline of query(), so that what it gives up on doesn't keep running.
      statement_timeout: Math.round(env.QUERY_TIMEOUT_MS * 0.8),
      lock_timeout: Math.round(env.QUERY_TIMEOUT_MS * 0.4),
    },
  });
  return { client, db: drizzle({ client }), answeredAt: 0 };
}

let pool = open();
export type Db = typeof pool.db;

const unavailable = () => new ApiError(503, "database_unavailable", "The database is unavailable. Try again.");

/** Queries still running on the old pool get 10 s to finish. */
function replacePool(old: typeof pool) {
  if (pool !== old) return;
  pool = open();
  old.client.close({ timeout: 10 }).catch(() => {});
}

const DEADLOCK = "40P01";

async function attempt<T>(used: typeof pool, run: (db: Db) => PromiseLike<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      const result = await run(used.db);
      used.answeredAt = performance.now();
      return result;
    } catch (error) {
      const code = postgresError(error)?.code;
      if (code) used.answeredAt = performance.now();
      // Deleting an account can deadlock with writes to its entries.
      if (code !== DEADLOCK || tries === 3) throw error;
    }
  }
}

/**
 * Runs a query with a deadline. When the node of the primary drops off the
 * network, its connections don't close, they go silent. So if nothing at all
 * was answered in that time the pool is replaced, and the next query connects
 * to whichever instance is the primary now. A database that is only slow keeps
 * its pool: more connections would make it slower.
 */
export async function query<T>(run: (db: Db) => PromiseLike<T>): Promise<T> {
  const used = pool;
  const startedAt = performance.now();
  let timer: Timer | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (used.answeredAt < startedAt) replacePool(used);
      reject(unavailable());
    }, env.QUERY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([attempt(used, run), deadline]);
  } catch (error) {
    if (!isUnavailable(error)) throw error;
    if (isConnectionLost(error)) replacePool(used);
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

/** Every replica migrates on start; the lock makes them take turns. */
export async function runMigrations(migrationsFolder: string) {
  const client = new SQL(env.DATABASE_URL, {
    max: 1,
    connectionTimeout: 5,
    connection: { ...dropVanished, lock_timeout: 10_000 },
  });
  try {
    await client`select pg_advisory_lock(7201)`;
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.close();
  }
}

export const closeDb = () => pool.client.close({ timeout: 5 });
