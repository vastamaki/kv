import { expect, test } from "bun:test";
import { count, eq, sql } from "drizzle-orm";
import { query } from "../src/db";
import { accounts, entries } from "../src/db/schema";
import { env } from "../src/env";
import { hashApiKey } from "../src/lib/api-key";
import { sweepAll } from "../src/modules/entries/service";
import { call, register } from "./helpers";

test("every endpoint refuses a missing or unknown API key", async () => {
  const requests: [string, string, unknown?][] = [
    ["GET", "/v1/account"],
    ["DELETE", "/v1/account"],
    ["POST", "/v1/account/rotate-key"],
    ["GET", "/v1/kv"],
    ["GET", "/v1/kv/k"],
    ["PUT", "/v1/kv/k", { value: 1 }],
    ["DELETE", "/v1/kv/k"],
  ];
  for (const [method, path, body] of requests) {
    for (const apiKey of [undefined, "kv_nope"]) {
      const { status, json } = await call(method, path, apiKey, body);
      expect([method, path, status, json.error]).toEqual([method, path, 401, "unauthorized"]);
    }
  }
});

test("the API key is stored only as a hash", async () => {
  const apiKey = await register();
  const rows = await query((db) => db.select().from(accounts));
  expect(JSON.stringify(rows)).not.toContain(apiKey);
});

test("rotating replaces the key and keeps the data", async () => {
  const old = await register();
  await call("PUT", "/v1/kv/k", old, { value: 1 });
  const { apiKey } = (await call("POST", "/v1/account/rotate-key", old)).json;
  expect((await call("GET", "/v1/kv/k", old)).status).toBe(401);
  expect((await call("GET", "/v1/kv/k", apiKey)).json.value).toBe(1);
});

test("deleting an account deletes its entries", async () => {
  const apiKey = await register();
  const { accountId } = (await call("GET", "/v1/account", apiKey)).json;
  await call("PUT", "/v1/kv/k", apiKey, { value: 1 });
  expect((await call("DELETE", "/v1/account", apiKey)).status).toBe(204);
  expect((await call("GET", "/v1/account", apiKey)).status).toBe(401);
  expect(await query((db) => db.select().from(entries).where(eq(entries.accountId, accountId)))).toEqual([]);
});

test("registration stops at the account cap", async () => {
  const { MAX_ACCOUNTS } = env;
  env.MAX_ACCOUNTS = 0;
  try {
    const { status, json } = await call("POST", "/v1/register");
    expect([status, json.error]).toEqual([503, "registration_full"]);
  } finally {
    env.MAX_ACCOUNTS = MAX_ACCOUNTS;
  }
});

test("concurrent registrations don't go over the account cap", async () => {
  const { MAX_ACCOUNTS } = env;
  const [total] = await query((db) => db.select({ n: count() }).from(accounts));
  env.MAX_ACCOUNTS = (total?.n ?? 0) + 2;
  try {
    const results = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/v1/register")));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    expect(results.filter((r) => r.json.error === "registration_full")).toHaveLength(18);
  } finally {
    env.MAX_ACCOUNTS = MAX_ACCOUNTS;
  }
});

test("registration has one path only, which the proxy can limit", async () => {
  for (const path of ["/v1/register/", "/v1//register", "/v1/%72egister", "/V1/register"])
    expect([path, (await call("POST", path)).status]).toEqual([path, 404]);
});

test("a rotation repeated with its idempotency key returns the same new key", async () => {
  const old = await register();
  const rotate = (apiKey: string, id: string) =>
    call("POST", "/v1/account/rotate-key", apiKey, undefined, { "idempotency-key": id });
  const id = crypto.randomUUID();
  const first = await rotate(old, id);
  expect(first.status).toBe(200);
  expect((await rotate(old, id)).json).toEqual(first.json);
  expect((await call("GET", "/v1/account", first.json.apiKey)).status).toBe(200);
  expect((await call("GET", "/v1/account", old)).status).toBe(401);
  expect((await rotate(old, crypto.randomUUID())).status).toBe(401);
  expect((await rotate(old, "guessable")).status).toBe(400);
  await call("POST", "/v1/account/rotate-key", first.json.apiKey);
  expect((await rotate(old, id)).status).toBe(401);
});

test("deleting an account while its entries are being swept works", async () => {
  for (let round = 0; round < 5; round++) {
    const apiKey = await register();
    await query((db) =>
      db.execute(sql`insert into entries (account_id, key, value, expires_at)
        select id, 'k' || n, '1', now() - interval '1 minute' from accounts, generate_series(1, 3000) n
        where key_hash = ${hashApiKey(apiKey)}`),
    );
    const [, deleted] = await Promise.all([sweepAll(), call("DELETE", "/v1/account", apiKey)]);
    expect(deleted.status).toBe(204);
  }
}, 30_000);
