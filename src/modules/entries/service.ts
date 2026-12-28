import { and, asc, eq, gt, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { query } from "../../db";
import { entries, MAX_BYTES_CHECK, MAX_KEYS_CHECK } from "../../db/schema";
import { holding } from "../../lib/body-budget";
import { ApiError, postgresError } from "../../lib/errors";
import { accountOf, assertAccount, unauthorized } from "../accounts/service";
import { type EntryModel, MAX_VALUE_BYTES } from "./model";

const notFound = () => new ApiError(404, "not_found", "No such key.");

const ownedBy = (keyHash: string) => eq(entries.accountId, accountOf(keyHash));
const alive = or(isNull(entries.expiresAt), gt(entries.expiresAt, sql`now()`));

const meta = { key: entries.key, bytes: entries.bytes, updatedAt: entries.updatedAt, expiresAt: entries.expiresAt };

const iso = <T extends { updatedAt: Date; expiresAt: Date | null }>(row: T) => ({
  ...row,
  updatedAt: row.updatedAt.toISOString(),
  expiresAt: row.expiresAt?.toISOString() ?? null,
});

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
  // The value is JSON already. Parsing it here would only cost memory.
  const { value, ...rest } = iso(row);
  return new Response(`${JSON.stringify(rest).slice(0, -1)},"value":${value}}`, {
    headers: { "content-type": "application/json" },
  });
}

/** `value` is JSON text, see parseEntry(). */
export async function putEntry(keyHash: string, key: string, { value, ttlSeconds }: EntryModel["put"]) {
  // t.Any() accepts a missing property
  if (value === undefined) throw new ApiError(400, "invalid_request", "The body needs a value.");
  if (Buffer.byteLength(value) > MAX_VALUE_BYTES) {
    throw new ApiError(413, "value_too_large", "A value can be at most 256 KiB as JSON.");
  }
  const row = {
    value,
    updatedAt: sql`now()`,
    expiresAt: ttlSeconds === undefined ? null : sql`now() + make_interval(secs => ${ttlSeconds})`,
  };
  const save = () =>
    query((db) =>
      db
        .insert(entries)
        .values({ ...row, accountId: accountOf(keyHash), key })
        .onConflictDoUpdate({ target: [entries.accountId, entries.key], set: row })
        .returning(meta),
    );
  try {
    const [saved] = await holding(value.length, save).catch(async (error) => {
      // Expired entries count until they are swept, so make room and try again.
      if (!isOverLimit(error) || !(await deleteExpiredOf(keyHash))) throw error;
      return holding(value.length, save);
    });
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

const isOverLimit = (error: unknown) =>
  [MAX_BYTES_CHECK, MAX_KEYS_CHECK].includes(postgresError(error)?.constraint ?? "");

/** Whether the account had any. */
async function deleteExpiredOf(keyHash: string) {
  const [first] = await query((db) =>
    db
      .delete(entries)
      .where(and(ownedBy(keyHash), lt(entries.expiresAt, sql`now()`)))
      .returning({ key: entries.key }),
  );
  return first !== undefined;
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

export async function listEntries(keyHash: string, { prefix, cursor, limit = 100 }: EntryModel["list"]) {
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

/** Sweeps until nothing is left. */
export async function sweepAll(batch = 1000) {
  let total = 0;
  for (let n = batch; n === batch; total += n) n = await sweepExpired(batch);
  return total;
}
