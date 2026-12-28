import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { env } from "../env";
import { ApiError, isUnavailable } from "../lib/errors";

function open() {
  const client = new SQL(env.DATABASE_URL, { max: 10, connectionTimeout: 3, idleTimeout: 60, maxLifetime: 1800 });
  return { client, db: drizzle({ client }) };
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

/**
 * Runs a query with a deadline. When the node of the primary drops off the
 * network, its connections don't close, they go silent. So a query that fails
 * this way also replaces the pool, and the next one connects to whichever
 * instance is the primary now.
 */
export async function query<T>(run: (db: Db) => PromiseLike<T>): Promise<T> {
  const used = pool;
  let timer: Timer | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      replacePool(used);
      reject(unavailable());
    }, env.QUERY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([run(used.db), deadline]);
  } catch (error) {
    if (!isUnavailable(error)) throw error;
    replacePool(used);
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

/** Every replica migrates on start; the lock makes them take turns. */
export async function runMigrations(migrationsFolder: string) {
  const client = new SQL(env.DATABASE_URL, { max: 1, connectionTimeout: 5 });
  try {
    await client`select pg_advisory_lock(7201)`;
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.close();
  }
}

export const closeDb = () => pool.client.close({ timeout: 5 });
