import { count, eq, inArray, sql } from "drizzle-orm";
import { query } from "../../db";
import { accounts } from "../../db/schema";
import { env } from "../../env";
import { hashApiKey, newApiKey, rotatedApiKey } from "../../lib/api-key";
import { ApiError } from "../../lib/errors";

export const unauthorized = () => new ApiError(401, "unauthorized", "Unknown API key.");

// Each operation looks the account up inside its own query, so the common path
// is one round trip: the database may be on the other node.
export const accountOf = (keyHash: string) => sql`(select id from accounts where key_hash = ${keyHash})`;

/** An empty result means either "nothing there" or "unknown API key". */
export async function assertAccount(keyHash: string) {
  const [row] = await query((db) => db.select({ id: accounts.id }).from(accounts).where(eq(accounts.keyHash, keyHash)));
  if (!row) throw unauthorized();
}

export async function register() {
  const apiKey = newApiKey();
  const [row] = await query((db) =>
    db.transaction(async (tx) => {
      // One at a time, or concurrent ones would all count the same total.
      await tx.execute(sql`select pg_advisory_xact_lock(7203)`);
      const [total] = await tx.select({ n: count() }).from(accounts);
      if ((total?.n ?? 0) >= env.MAX_ACCOUNTS) {
        throw new ApiError(503, "registration_full", "No more accounts can be registered right now.");
      }
      return tx
        .insert(accounts)
        .values({ keyHash: hashApiKey(apiKey) })
        .returning({ accountId: accounts.id });
    }),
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

/**
 * With an idempotency key the new API key is derived from it and the old one,
 * so a client that lost the response can repeat the request and get it again.
 */
export async function rotateApiKey(oldKey: string, idempotencyKey?: string) {
  const apiKey = idempotencyKey ? rotatedApiKey(oldKey, idempotencyKey) : newApiKey();
  const keyHash = hashApiKey(apiKey);
  const [row] = await query((db) =>
    db
      .update(accounts)
      .set({ keyHash })
      .where(inArray(accounts.keyHash, idempotencyKey ? [hashApiKey(oldKey), keyHash] : [hashApiKey(oldKey)]))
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
