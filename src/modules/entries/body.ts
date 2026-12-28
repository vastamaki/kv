import { holding } from "../../lib/body-budget";
import { ApiError } from "../../lib/errors";
import { MAX_BODY_BYTES } from "./model";

// JSON.parse turns these into Infinity, and JSON.stringify that into null.
// Checking every number takes longer than parsing, so only do it for text that
// has a two-digit exponent or a very long number.
const MAYBE_INFINITE = /\d[eE]\+?\d{2}|\d{299}/;
function finite(_key: string, value: unknown) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new ApiError(400, "invalid_request", "The body has a number that is too large.");
  }
  return value;
}

/**
 * Parses the body of a PUT, with `value` turned back into JSON text at once.
 * Parsed, 256 KiB of JSON can take up many megabytes, so that form must not
 * stay in memory while the request waits for the database.
 */
export async function parseEntry({ request }: { request: Request }) {
  const length = Number(request.headers.get("content-length") ?? MAX_BODY_BYTES);
  const text = await holding(length, () => request.text());
  try {
    const body: unknown = MAYBE_INFINITE.test(text) ? JSON.parse(text, finite) : JSON.parse(text);
    if (typeof body !== "object" || body === null || !("value" in body)) return {};
    return { value: JSON.stringify(body.value), ttlSeconds: "ttlSeconds" in body ? body.ttlSeconds : undefined };
  } catch (error) {
    if (error instanceof RangeError) throw new ApiError(400, "invalid_request", "The body is nested too deeply.");
    throw error;
  }
}
