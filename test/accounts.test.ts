import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { query } from "../src/db";
import { accounts, entries } from "../src/db/schema";
import { env } from "../src/env";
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
