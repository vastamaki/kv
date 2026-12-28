import { Elysia, t } from "elysia";
import { ApiError } from "../lib/errors";
import { authenticated, secured } from "../plugins/auth";
import * as entries from "../services/entries";
import { deletedResponses, errors, integer, Time } from "./schemas";

/** Of the JSON text of a value. */
const MAX_VALUE_BYTES = 256 * 1024;
export const MAX_BODY_BYTES = 2 * MAX_VALUE_BYTES;
const MAX_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

const Key = t.String({
  pattern: "^[A-Za-z0-9_][A-Za-z0-9_.:@~-]{0,255}$",
  description: "1 to 256 characters: letters, digits and _ . : @ ~ -, starting with a letter, digit or _.",
  examples: ["user:42:settings"],
});

const Meta = {
  key: t.String(),
  bytes: integer({ description: "What the entry counts towards the storage limit: key plus value as JSON." }),
  updatedAt: Time,
  expiresAt: t.Union([Time, t.Null()]),
};

export const entryRoutes = new Elysia({ prefix: "/v1/kv", tags: ["Key-value"], detail: secured })
  .use(authenticated)
  .get("", ({ keyHash, query }) => entries.listEntries(keyHash, { ...query, limit: query.limit ?? 100 }), {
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
  .get("/:key", ({ keyHash, params }) => entries.getEntry(keyHash, params.key), {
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
      return entries.putEntry(keyHash, params.key, body.value, body.ttlSeconds);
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
      await entries.deleteEntry(keyHash, params.key);
      set.status = 204;
    },
    {
      detail: { summary: "Delete a key", operationId: "deleteKey", responses: deletedResponses(400, 401, 404) },
      params: t.Object({ key: Key }),
    },
  );
