import { openapi } from "@elysiajs/openapi";
import { Elysia, t } from "elysia";
import { ApiError } from "./errors";
import * as store from "./store";

/** Of the JSON text of a value. */
const MAX_VALUE_BYTES = 256 * 1024;
export const MAX_BODY_BYTES = 2 * MAX_VALUE_BYTES;
const MAX_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

const Key = t.String({
  pattern: "^[A-Za-z0-9_][A-Za-z0-9_.:@~-]{0,255}$",
  description: "1 to 256 characters: letters, digits and _ . : @ ~ -, starting with a letter, digit or _.",
  examples: ["user:42:settings"],
});
/** Not t.Integer, which also takes strings and shows up in the spec as "string or integer". */
const integer = (options: { minimum?: number; maximum?: number; description?: string } = {}) =>
  t.Number({ ...options, multipleOf: 1 });
const Time = t.String({ format: "date-time" });
const Meta = {
  key: t.String(),
  bytes: integer({ description: "What the entry counts towards the storage limit: key plus value as JSON." }),
  updatedAt: Time,
  expiresAt: t.Union([Time, t.Null()]),
};
const ApiKeyResult = t.Object({
  accountId: t.String({ format: "uuid" }),
  apiKey: t.String({ description: "Shown only this once. It can't be recovered if lost." }),
});
const ErrorBody = t.Object({ error: t.String({ examples: ["not_found"] }), message: t.String() });
const errors = <const S extends number>(...statuses: S[]) =>
  Object.fromEntries(statuses.map((s) => [s, ErrorBody])) as Record<S, typeof ErrorBody>;

// Written by hand because the plugin gives a t.Void() response an invalid content.
const deletedResponses = (...statuses: number[]) => ({
  204: { description: "Deleted" },
  ...Object.fromEntries(
    statuses.map((s) => [
      s,
      { description: `Response for status ${s}`, content: { "application/json": { schema: ErrorBody } } },
    ]),
  ),
});

const DESCRIPTION = `Store JSON values under string keys.

1. \`POST /v1/register\` gives you an API key. No email or other details needed.
2. Send it as \`Authorization: Bearer <key>\` on every other request.

Each account has its own keys and can store 10 MiB in at most 10,000 keys. One value can be up to 256 KiB.
The API key is shown once and can't be recovered, so keep it safe.`;

const secured = { security: [{ apiKey: [] }] };

const authenticated = new Elysia({ name: "authenticated" }).derive({ as: "scoped" }, ({ headers }) => {
  const token = headers.authorization?.match(/^Bearer +(\S+)$/i)?.[1];
  if (!token) throw new ApiError(401, "unauthorized", "Send your API key as Authorization: Bearer <key>.");
  return { keyHash: store.hashApiKey(token) };
});

const account = new Elysia({ prefix: "/v1/account", tags: ["Account"], detail: secured })
  .use(authenticated)
  .get("", ({ keyHash }) => store.getAccount(keyHash), {
    detail: { summary: "Usage and limits", operationId: "getAccount" },
    response: {
      200: t.Object({
        accountId: t.String({ format: "uuid" }),
        createdAt: Time,
        usedBytes: integer(),
        maxBytes: integer(),
        usedKeys: integer(),
        maxKeys: integer(),
      }),
      ...errors(401),
    },
  })
  .post("/rotate-key", ({ keyHash }) => store.rotateApiKey(keyHash), {
    detail: {
      summary: "Replace the API key",
      description: "The old key stops working at once.",
      operationId: "rotateApiKey",
    },
    response: { 200: ApiKeyResult, ...errors(401) },
  })
  .delete(
    "",
    async ({ keyHash, set }) => {
      await store.deleteAccount(keyHash);
      set.status = 204;
    },
    {
      detail: {
        summary: "Delete the account and everything in it",
        operationId: "deleteAccount",
        responses: deletedResponses(401),
      },
    },
  );

const kv = new Elysia({ prefix: "/v1/kv", tags: ["Key-value"], detail: secured })
  .use(authenticated)
  .get("", ({ keyHash, query }) => store.listEntries(keyHash, { ...query, limit: query.limit ?? 100 }), {
    detail: { summary: "List keys", description: "In byte order, without values.", operationId: "listKeys" },
    query: t.Object({
      prefix: t.Optional(Key),
      cursor: t.Optional(t.String({ ...Key, description: "nextCursor of the previous page." })),
      limit: t.Optional(t.Integer({ minimum: 1, maximum: 1000, default: 100 })),
    }),
    response: {
      200: t.Object({ keys: t.Array(t.Object(Meta)), nextCursor: t.Union([t.String(), t.Null()]) }),
      ...errors(400, 401),
    },
  })
  .get("/:key", ({ keyHash, params }) => store.getEntry(keyHash, params.key), {
    detail: { summary: "Get a value", operationId: "getValue" },
    params: t.Object({ key: Key }),
    response: {
      200: t.Object({ ...Meta, value: t.Any({ description: "Any JSON value" }) }),
      ...errors(400, 401, 404),
    },
  })
  .put(
    "/:key",
    ({ keyHash, params, body }) => {
      // t.Any() accepts a missing property
      if (body.value === undefined) throw new ApiError(400, "invalid_request", "The body needs a value.");
      if (Buffer.byteLength(JSON.stringify(body.value)) > MAX_VALUE_BYTES) {
        throw new ApiError(413, "value_too_large", "A value can be at most 256 KiB as JSON.");
      }
      return store.putEntry(keyHash, params.key, body.value, body.ttlSeconds);
    },
    {
      parse: "json",
      detail: {
        summary: "Set a value",
        description: "Creates the key or replaces its value and expiry.",
        operationId: "putValue",
      },
      params: t.Object({ key: Key }),
      body: t.Object({
        value: t.Any({ description: "Any JSON value", examples: [{ theme: "dark" }] }),
        ttlSeconds: t.Optional(
          integer({
            minimum: 1,
            maximum: MAX_TTL_SECONDS,
            description: "The key disappears after this long. Leave out to keep it until deleted.",
          }),
        ),
      }),
      response: { 200: t.Object(Meta), ...errors(400, 401, 413, 507) },
    },
  )
  .delete(
    "/:key",
    async ({ keyHash, params, set }) => {
      await store.deleteEntry(keyHash, params.key);
      set.status = 204;
    },
    {
      detail: { summary: "Delete a key", operationId: "deleteKey", responses: deletedResponses(400, 401, 404) },
      params: t.Object({ key: Key }),
    },
  );

export const app = new Elysia({ serve: { maxRequestBodySize: MAX_BODY_BYTES } })
  .onError(({ error, code, status }) => {
    if (error instanceof ApiError) return status(error.status, { error: error.code, message: error.message });
    switch (code) {
      case "VALIDATION": {
        if (error.type === "response") break;
        const [problem] = error.all;
        const where = `${error.type}${problem && "path" in problem ? problem.path.replaceAll("/", ".") : ""}`;
        const what = problem && "message" in problem ? problem.message : "Invalid value";
        return status(400, { error: "invalid_request", message: `${where}: ${what}` });
      }
      case "PARSE":
        return status(400, { error: "invalid_request", message: "The body is not valid JSON." });
      case "NOT_FOUND":
        return status(404, { error: "no_such_route", message: "See /openapi for the documentation." });
    }
    console.error(error);
    return status(500, { error: "internal", message: "Something went wrong." });
  })
  .use(
    openapi({
      documentation: {
        info: { title: "kv", version: "1.0.0", description: DESCRIPTION },
        servers: [{ url: "/" }],
        components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer" } } },
      },
    }),
  )
  .get("/", ({ redirect }) => redirect("/openapi"), { detail: { hide: true } })
  .get("/healthz", () => "ok", { detail: { hide: true } })
  .post("/v1/register", () => store.register(), {
    detail: {
      summary: "Create an account and get its API key",
      operationId: "register",
      tags: ["Account"],
      security: [],
    },
    response: { 200: ApiKeyResult, ...errors(429, 503) },
  })
  .use(account)
  .use(kv);
