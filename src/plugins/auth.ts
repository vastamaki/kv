import { Elysia } from "elysia";
import { hashApiKey } from "../lib/api-key";
import { ApiError } from "../lib/errors";

/** For the detail of routes that use `authenticated`. */
export const secured = { security: [{ apiKey: [] }] };

export const authenticated = new Elysia({ name: "authenticated" }).derive({ as: "scoped" }, ({ headers }) => {
  const token = headers.authorization?.match(/^Bearer +(\S+)$/i)?.[1];
  if (!token) throw new ApiError(401, "unauthorized", "Send your API key as Authorization: Bearer <key>.");
  return { apiKey: token, keyHash: hashApiKey(token) };
});
