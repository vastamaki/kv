import { and, asc, count, eq, gt, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { query } from "./db";
import { accounts, entries, MAX_BYTES_CHECK, MAX_KEYS_CHECK } from "./db/schema";
import { env } from "./env";
import { ApiError, postgresError } from "./errors";

const newApiKey = () =>
  `kv_${crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true })}`;

/** The keys are 256 random bits, so a plain hash is enough. */
export const hashApiKey = (apiKey: string) => new Bun.CryptoHasher("sha256").update(apiKey).digest("hex");

const unauthorized = () => new ApiError(401, "unauthorized", "Unknown API key.");
const notFound = () => new ApiError(404, "not_found", "No such key.");

// Each operation looks the account up inside its own query, so the common path
// is one round trip: the database may be on the other node.
const accountOf = (keyHash: string) => sql`(select id from accounts where key_hash = ${keyHash})`;
const ownedBy = (keyHash: string) => eq(entries.accountId, accountOf(keyHash));
const alive = or(isNull(entries.expiresAt), gt(entries.expiresAt, sql`now()`));

/** An empty result means either "nothing there" or "unknown API key". */
async function assertAccount(keyHash: string) {
  const [row] = await query((db) => db.select({ id: accounts.id }).from(accounts).where(eq(accounts.keyHash, keyHash)));
  if (!row) throw unauthorized();
}

const meta = { key: entries.key, bytes: entries.bytes, updatedAt: entries.updatedAt, expiresAt: entries.expiresAt };

const iso = <T extends { updatedAt: Date; expiresAt: Date | null }>(row: T) => ({
  ...row,
  updatedAt: row.updatedAt.toISOString(),
  expiresAt: row.expiresAt?.toISOString() ?? null,
});

export async function register() {
  const [total] = await query((db) => db.select({ n: count() }).from(accounts));
  if ((total?.n ?? 0) >= env.MAX_ACCOUNTS) {
    throw new ApiError(503, "registration_full", "No more accounts can be registered right now.");
  }
  const apiKey = newApiKey();
  const [row] = await query((db) =>
    db
      .insert(accounts)
      .values({ keyHash: hashApiKey(apiKey) })
      .returning({ accountId: accounts.id }),
  );
  if (!row) throw new Error("insert returned no account");
  return { accountId: row.accountId, apiKey };
}

export async function getAccount(keyHash: string) {
  const [row] = await query((db) => db.select().from(accounts).where(eq(accounts.keyHash, keyHash)));
  if (!row) throw unauthorized();
  return {
    accountId: row.id,
    createdAt: row.createdAt.toISOString(),
    usedBytes: row.usedBytes,
    maxBytes: row.maxBytes,
    usedKeys: row.usedKeys,
    maxKeys: row.maxKeys,
  };
}

export async function rotateApiKey(keyHash: string) {
  const apiKey = newApiKey();
  const [row] = await query((db) =>
    db
      .update(accounts)
      .set({ keyHash: hashApiKey(apiKey) })
      .where(eq(accounts.keyHash, keyHash))
      .returning({ accountId: accounts.id }),
  );
  if (!row) throw unauthorized();
  return { accountId: row.accountId, apiKey };
}

export async function deleteAccount(keyHash: string) {
  const deleted = await query((db) =>
    db.delete(accounts).where(eq(accounts.keyHash, keyHash)).returning({ id: accounts.id }),
  );
  if (!deleted.length) throw unauthorized();
}

export async function getEntry(keyHash: string, key: string) {
  const [row] = await query((db) =>
    db
      .select({ ...meta, value: entries.value })
      .from(entries)
      .where(and(ownedBy(keyHash), eq(entries.key, key), alive)),
  );
  if (!row) {
    await assertAccount(keyHash);
    throw notFound();
  }
  return { ...iso(row), value: JSON.parse(row.value) as unknown };
}

export async function putEntry(keyHash: string, key: string, value: unknown, ttlSeconds?: number) {
  const row = {
    value: JSON.stringify(value),
    updatedAt: sql`now()`,
    expiresAt: ttlSeconds === undefined ? null : sql`now() + make_interval(secs => ${ttlSeconds})`,
  };
  try {
    const [saved] = await query((db) =>
      db
        .insert(entries)
        .values({ ...row, accountId: accountOf(keyHash), key })
        .onConflictDoUpdate({ target: [entries.accountId, entries.key], set: row })
        .returning(meta),
    );
    if (!saved) throw new Error("upsert returned no entry");
    return iso(saved);
  } catch (error) {
    const pg = postgresError(error);
    // not_null_violation: accountOf() found nobody. foreign_key_violation: deleted meanwhile.
    if (pg?.code === "23502" || pg?.code === "23503") throw unauthorized();
    if (pg?.constraint === MAX_BYTES_CHECK) {
      throw new ApiError(507, "storage_limit", "This would go over the account's storage limit.");
    }
    if (pg?.constraint === MAX_KEYS_CHECK) {
      throw new ApiError(507, "key_limit", "The account has reached its maximum number of keys.");
    }
    throw error;
  }
}

export async function deleteEntry(keyHash: string, key: string) {
  const deleted = await query((db) =>
    db
      .delete(entries)
      .where(and(ownedBy(keyHash), eq(entries.key, key), alive))
      .returning({ key: entries.key }),
  );
  if (!deleted.length) {
    await assertAccount(keyHash);
    throw notFound();
  }
}

export async function listEntries(keyHash: string, options: { prefix?: string; cursor?: string; limit: number }) {
  const { prefix, cursor, limit } = options;
  // Keys are ASCII, so everything with the prefix sorts below prefix + DEL.
  const range = prefix ? and(gte(entries.key, prefix), lt(entries.key, `${prefix}\x7f`)) : undefined;
  const rows = await query((db) =>
    db
      .select(meta)
      .from(entries)
      .where(and(ownedBy(keyHash), range, cursor ? gt(entries.key, cursor) : undefined, alive))
      .orderBy(asc(entries.key))
      .limit(limit + 1),
  );
  if (!rows.length) await assertAccount(keyHash);
  const page = rows.slice(0, limit);
  return { keys: page.map(iso), nextCursor: rows.length > limit ? (page.at(-1)?.key ?? null) : null };
}

/**
 * Deletes expired entries, which reads already ignore, to free their quota.
 * The advisory lock lets one replica sweep at a time, and skip locked avoids
 * waiting on (and deadlocking with) entries that are being written.
 */
export async function sweepExpired(batch = 1000) {
  const deleted = await query((db) =>
    db.transaction(async (tx) => {
      const [lock] = await tx.select({ ok: sql<boolean>`pg_try_advisory_xact_lock(7202)` }).from(sql`(select 1) one`);
      if (!lock?.ok) return [];
      const expired = await tx
        .select({ accountId: entries.accountId, key: entries.key })
        .from(entries)
        .where(lt(entries.expiresAt, sql`now()`))
        .limit(batch)
        .for("update", { skipLocked: true });
      if (!expired.length) return [];
      return tx
        .delete(entries)
        .where(
          inArray(
            sql`(${entries.accountId}, ${entries.key})`,
            expired.map((e) => sql`(${e.accountId}::uuid, ${e.key})`),
          ),
        )
        .returning({ key: entries.key });
    }),
  );
  return deleted.length;
}
