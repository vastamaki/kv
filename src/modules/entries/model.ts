import { type Static, t } from "elysia";
import { integer, Time } from "../../lib/schemas";

/** Of the JSON text of a value. */
export const MAX_VALUE_BYTES = 256 * 1024;
/** Leaves room for whitespace and escapes. */
export const MAX_BODY_BYTES = 2 * MAX_VALUE_BYTES;
const MAX_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

const Key = t.String({
  pattern: "^[A-Za-z0-9_][A-Za-z0-9_.:@~-]{0,255}$",
  description: "1 to 256 characters: letters, digits and _ . : @ ~ -, starting with a letter, digit or _.",
  examples: ["user:42:settings"],
});

const meta = {
  key: t.String(),
  bytes: integer({ description: "What the entry counts towards the storage limit: key plus value as JSON." }),
  updatedAt: Time,
  expiresAt: t.Union([Time, t.Null()]),
};

export const EntryModel = {
  params: t.Object({ key: Key }),
  put: t.Object({
    value: t.Any({ description: "Any JSON value", examples: [{ theme: "dark" }] }),
    ttlSeconds: t.Optional(
      integer({
        minimum: 1,
        maximum: MAX_TTL_SECONDS,
        description: "The key disappears after this long. Leave out to keep it until deleted.",
      }),
    ),
  }),
  list: t.Object({
    prefix: t.Optional(Key),
    cursor: t.Optional(t.String({ ...Key, description: "nextCursor of the previous page." })),
    limit: t.Optional(integer({ minimum: 1, maximum: 1000, default: 100 })),
  }),
  meta: t.Object(meta),
  entry: t.Object({ ...meta, value: t.Any({ description: "Any JSON value" }) }),
  page: t.Object({ keys: t.Array(t.Object(meta)), nextCursor: t.Union([t.String(), t.Null()]) }),
} as const;

export type EntryModel = { [k in keyof typeof EntryModel]: Static<(typeof EntryModel)[k]> };
