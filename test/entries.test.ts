import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { query } from "../src/db";
import { accounts, entries } from "../src/db/schema";
import { hashApiKey } from "../src/lib/api-key";
import { sweepAll, sweepExpired } from "../src/modules/entries/service";
import { call, register, usage } from "./helpers";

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

test("invalid requests get a 400", async () => {
  const apiKey = await register();
  const requests: [string, string, unknown?][] = [
    ["PUT", "/v1/kv/k", {}],
    ["PUT", "/v1/kv/k", "{nope"],
    ["PUT", "/v1/kv/k", "null"],
    ["PUT", "/v1/kv/k", "[1]"],
    ["PUT", "/v1/kv/k", '{"value":[1e999]}'],
    ["PUT", "/v1/kv/k", `{"value":-${"9".repeat(300)}e9}`],
    ["PUT", "/v1/kv/k", `{"value":${"[".repeat(100_000)}${"]".repeat(100_000)}}`],
    ["PUT", "/v1/kv/k", { value: 1, ttlSeconds: "60" }],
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
    const request = `${path} ${JSON.stringify(body)}`.slice(0, 60);
    expect([request, status, json.error]).toEqual([request, 400, "invalid_request"]);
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

test("a sweep doesn't stop after one batch", async () => {
  const apiKey = await register();
  for (let i = 0; i < 7; i++) await call("PUT", `/v1/kv/batch${i}`, apiKey, { value: 1, ttlSeconds: 60 });
  for (let i = 0; i < 7; i++) await expireNow(`batch${i}`);
  expect(await sweepAll(3)).toBe(7);
  expect(await usage(apiKey)).toEqual([0, 0]);
});

test("expired keys make room for new ones without waiting for the sweep", async () => {
  const apiKey = await register();
  await setLimits(apiKey, { maxKeys: 2 });
  await call("PUT", "/v1/kv/full1", apiKey, { value: 1, ttlSeconds: 60 });
  await call("PUT", "/v1/kv/full2", apiKey, { value: 1 });
  expect((await call("PUT", "/v1/kv/full3", apiKey, { value: 1 })).status).toBe(507);
  await expireNow("full1");
  expect((await call("PUT", "/v1/kv/full3", apiKey, { value: 1 })).status).toBe(200);
  expect(await usage(apiKey)).toEqual([2, 12]);
});

test("large bodies are refused while too many are held, and accepted again after", async () => {
  const apiKey = await register();
  const value = "x".repeat(200_000);
  const put = (i: number) => call("PUT", `/v1/kv/large${i % 3}`, apiKey, { value });
  const results = await Promise.all(Array.from({ length: 300 }, (_, i) => put(i)));
  const refused = results.filter((r) => r.status !== 200);
  expect(refused.length).toBeGreaterThan(0);
  expect(refused.length).toBeLessThan(300);
  expect(new Set(refused.map((r) => r.json.error))).toEqual(new Set(["busy"]));
  expect((await put(0)).status).toBe(200);
}, 20_000);
