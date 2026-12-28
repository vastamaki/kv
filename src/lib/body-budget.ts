import { ApiError } from "./errors";

const MAX_HELD_BYTES = 32 * 1024 * 1024;
let held = 0;

/** Runs something that keeps a request body in memory, if there is room for it: many at once could use it all up. */
export async function holding<T>(bytes: number, run: () => Promise<T>): Promise<T> {
  if (held + bytes > MAX_HELD_BYTES) throw new ApiError(503, "busy", "Too many large requests at once. Try again.");
  held += bytes;
  try {
    return await run();
  } finally {
    held -= bytes;
  }
}
