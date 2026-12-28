import { t } from "elysia";

/** Not t.Integer, which also takes strings and shows up in the spec as "string or integer". */
export const integer = (options: { minimum?: number; maximum?: number; default?: number; description?: string } = {}) =>
  t.Number({ ...options, multipleOf: 1 });

export const Time = t.String({ format: "date-time" });

const ErrorBody = t.Object({ error: t.String({ examples: ["not_found"] }), message: t.String() });
const tooMany = "Too many requests. Sent by the proxy, as plain text.";
/** Response schemas for the given error statuses, and for those that every endpoint has. */
export const errors = <const S extends number>(...statuses: S[]) => ({
  ...(Object.fromEntries(statuses.map((s) => [s, ErrorBody])) as Record<S, typeof ErrorBody>),
  429: t.String({ description: tooMany }),
  503: ErrorBody,
});

// Written by hand because the plugin gives a t.Void() response an invalid content.
export const deletedResponses = (...statuses: number[]) => ({
  204: { description: "Deleted" },
  429: { description: tooMany, content: { "text/plain": { schema: t.String() } } },
  ...Object.fromEntries(
    [...statuses, 503].map((s) => [
      s,
      { description: `Response for status ${s}`, content: { "application/json": { schema: ErrorBody } } },
    ]),
  ),
});
