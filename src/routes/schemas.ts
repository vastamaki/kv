import { t } from "elysia";

/** Not t.Integer, which also takes strings and shows up in the spec as "string or integer". */
export const integer = (options: { minimum?: number; maximum?: number; description?: string } = {}) =>
  t.Number({ ...options, multipleOf: 1 });

export const Time = t.String({ format: "date-time" });

const ErrorBody = t.Object({ error: t.String({ examples: ["not_found"] }), message: t.String() });
/** Response schemas for the given error statuses. */
export const errors = <const S extends number>(...statuses: S[]) =>
  Object.fromEntries(statuses.map((s) => [s, ErrorBody])) as Record<S, typeof ErrorBody>;

// Written by hand because the plugin gives a t.Void() response an invalid content.
export const deletedResponses = (...statuses: number[]) => ({
  204: { description: "Deleted" },
  ...Object.fromEntries(
    statuses.map((s) => [
      s,
      { description: `Response for status ${s}`, content: { "application/json": { schema: ErrorBody } } },
    ]),
  ),
});
