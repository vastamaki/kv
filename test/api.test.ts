import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "../src/app";
import { query } from "../src/db";
import { accounts, entries } from "../src/db/schema";
import { hashApiKey, sweepExpired } from "../src/store";

async function call(method: string, path: string, apiKey?: string, body?: unknown) {
  const response = await app.handle(
    new Request(`http://kv.test${path}`, {
      method,
      headers: {
        ...(apiKey && { authorization: `Bearer ${apiKey}` }),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  // biome-ignore lint/suspicious/noExplicitAny: tests read whatever comes back
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, json, text };
}

async function register(): Promise<string> {
  const { status, json } = await call("POST", "/v1/register");
  expect(status).toBe(200);
  return json.apiKey;
}

const usage = async (apiKey: string) => {
  const { json } = await call("GET", "/v1/account", apiKey);
  return [json.usedKeys, json.usedBytes];
};

const setLimits = (apiKey: string, limits: { maxBytes?: number; maxKeys?: number }) =>
  query((db) =>
    db
      .update(accounts)
      .set(limits)
      .where(eq(accounts.keyHash, hashApiKey(apiKey))),
  );

const expireNow = (key: string) =>
  query((db) =>
    db
      .update(entries)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(entries.key, key)),
  );

test("any JSON value comes back as it was stored", async () => {
  const apiKey = await register();
  const values = [
    { b: 1, a: [true, null, "ä🎈"] },
    "text",
    0,
    1.5,
    false,
    null,
    [],
    "nul \u0000 and \ud800",
    '{"x":1}',
  ];
  for (const value of values) {
    expect((await call("PUT", "/v1/kv/k", apiKey, { value })).status).toBe(200);
    const { status, json } = await call("GET", "/v1/kv/k", apiKey);
    expect(status).toBe(200);
    expect(JSON.stringify(json.value)).toBe(JSON.stringify(value));
  }
});

test("a percent-encoded key is the same key", async () => {
  const apiKey = await register();
  await call("PUT", `/v1/kv/${encodeURIComponent("user:4@x")}`, apiKey, { value: 1 });
  expect((await call("GET", "/v1/kv/user:4@x", apiKey)).json.value).toBe(1);
});

test("accounts can't see each other's keys", async () => {
  const [a, b] = [await register(), await register()];
  await call("PUT", "/v1/kv/shared", a, { value: "a" });
  expect((await call("GET", "/v1/kv/shared", b)).status).toBe(404);
  expect((await call("DELETE", "/v1/kv/shared", b)).status).toBe(404);
  await call("PUT", "/v1/kv/shared", b, { value: "b" });
  expect((await call("GET", "/v1/kv/shared", a)).json.value).toBe("a");
  expect((await call("GET", "/v1/kv", b)).json.keys).toHaveLength(1);
});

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

test("invalid requests get a 400", async () => {
  const apiKey = await register();
  const requests: [string, string, unknown?][] = [
    ["PUT", "/v1/kv/k", {}],
    ["PUT", "/v1/kv/k", "{nope"],
    ["PUT", "/v1/kv/k", { value: 1, ttlSeconds: 0 }],
    ["PUT", "/v1/kv/k", { value: 1, ttlSeconds: 1.5 }],
    ["PUT", "/v1/kv/a%2Fb", { value: 1 }],
    ["PUT", `/v1/kv/${"k".repeat(257)}`, { value: 1 }],
    ["GET", "/v1/kv/a%00"],
    ["GET", "/v1/kv?limit=0"],
    ["GET", "/v1/kv?limit=1001"],
    ["GET", "/v1/kv?prefix=%25"],
  ];
  for (const [method, path, body] of requests) {
    const { status, json } = await call(method, path, apiKey, body);
    expect([path.slice(0, 40), body, status, json.error]).toEqual([path.slice(0, 40), body, 400, "invalid_request"]);
  }
});

test("a value over 256 KiB is refused", async () => {
  const apiKey = await register();
  const max = 256 * 1024 - 2; // the quotes
  expect((await call("PUT", "/v1/kv/k", apiKey, { value: "x".repeat(max) })).status).toBe(200);
  expect((await call("PUT", "/v1/kv/k", apiKey, { value: "x".repeat(max + 1) })).status).toBe(413);
});

test("listing pages through a prefix in byte order", async () => {
  const apiKey = await register();
  for (const key of ["b:2", "a", "b:10", "B:1", "b:~", "b", "c", "b:1"])
    await call("PUT", `/v1/kv/${key}`, apiKey, { value: 1 });
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const { json } = await call("GET", `/v1/kv?prefix=b:&limit=2${cursor ? `&cursor=${cursor}` : ""}`, apiKey);
    seen.push(...json.keys.map((k: { key: string }) => k.key));
    cursor = json.nextCursor;
  } while (cursor);
  expect(seen).toEqual(["b:1", "b:10", "b:2", "b:~"]);
  expect((await call("GET", "/v1/kv", apiKey)).json.keys).toHaveLength(8);
});

test("usage follows creates, updates, deletes and concurrent writes", async () => {
  const apiKey = await register();
  await call("PUT", "/v1/kv/ab", apiKey, { value: "ä" }); // 2 + 4
  expect(await usage(apiKey)).toEqual([1, 6]);
  await call("PUT", "/v1/kv/ab", apiKey, { value: 1 });
  expect(await usage(apiKey)).toEqual([1, 3]);
  await Promise.all(Array.from({ length: 40 }, (_, i) => call("PUT", `/v1/kv/k${i % 4}`, apiKey, { value: i % 10 })));
  expect(await usage(apiKey)).toEqual([5, 15]);
  expect((await call("DELETE", "/v1/kv/ab", apiKey)).status).toBe(204);
  expect((await call("DELETE", "/v1/kv/ab", apiKey)).status).toBe(404);
  expect(await usage(apiKey)).toEqual([4, 12]);
});

test("a write over a limit fails and changes nothing, also when racing", async () => {
  const apiKey = await register();
  await setLimits(apiKey, { maxBytes: 20, maxKeys: 3 });
  const over = await call("PUT", "/v1/kv/k", apiKey, { value: "x".repeat(20) });
  expect([over.status, over.json.error]).toEqual([507, "storage_limit"]);
  expect(await usage(apiKey)).toEqual([0, 0]);
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => call("PUT", `/v1/kv/k${i}`, apiKey, { value: 1 })));
  expect(results.filter((r) => r.status === 200)).toHaveLength(3);
  expect(results.filter((r) => r.json.error === "key_limit")).toHaveLength(3);
  expect(await usage(apiKey)).toEqual([3, 9]);
});

test("expired keys are gone at once and swept later", async () => {
  const apiKey = await register();
  const put = await call("PUT", "/v1/kv/short", apiKey, { value: 1, ttlSeconds: 60 });
  expect(new Date(put.json.expiresAt).getTime() - new Date(put.json.updatedAt).getTime()).toBe(60_000);
  await call("PUT", "/v1/kv/other", apiKey, { value: 1 });
  await expireNow("short");
  expect((await call("GET", "/v1/kv/short", apiKey)).status).toBe(404);
  expect((await call("DELETE", "/v1/kv/short", apiKey)).status).toBe(404);
  expect((await call("GET", "/v1/kv", apiKey)).json.keys).toHaveLength(1);
  expect(await sweepExpired()).toBe(1);
  expect(await sweepExpired()).toBe(0);
  expect(await usage(apiKey)).toEqual([1, 6]);
});

test("setting a key without a ttl clears the old expiry", async () => {
  const apiKey = await register();
  await call("PUT", "/v1/kv/again", apiKey, { value: 1, ttlSeconds: 60 });
  await expireNow("again");
  expect((await call("PUT", "/v1/kv/again", apiKey, { value: 2 })).json.expiresAt).toBeNull();
  expect((await call("GET", "/v1/kv/again", apiKey)).json.value).toBe(2);
});

test("the OpenAPI spec covers every endpoint", async () => {
  const { json } = await call("GET", "/openapi/json");
  expect(json.openapi).toStartWith("3.");
  const operations = Object.values(json.paths as Record<string, Record<string, { operationId: string }>>)
    .flatMap((path) => Object.values(path))
    .map((operation) => operation.operationId);
  expect(operations.sort()).toEqual(
    ["deleteAccount", "deleteKey", "getAccount", "getValue", "listKeys", "putValue", "register", "rotateApiKey"].sort(),
  );
  expect(json.paths["/v1/kv/{key}"].get.security).toEqual([{ apiKey: [] }]);
  expect(json.paths["/v1/register"].post.security).toEqual([]);
  expect(json.paths["/v1/kv/{key}"].delete.responses["204"]).toEqual({ description: "Deleted" });
  const { content } = json.paths["/v1/kv/{key}"].put.requestBody;
  expect(Object.keys(content)).toEqual(["application/json"]);
  expect(content["application/json"].schema.properties.ttlSeconds).toMatchObject({ type: "number", multipleOf: 1 });
});

test("registration stops at the account cap", async () => {
  let last = await call("POST", "/v1/register");
  for (let i = 0; i < 50 && last.status === 200; i++) last = await call("POST", "/v1/register");
  expect([last.status, last.json.error]).toEqual([503, "registration_full"]);
});
