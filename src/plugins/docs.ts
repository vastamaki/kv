import { openapi } from "@elysiajs/openapi";

const DESCRIPTION = `Store JSON values under string keys.

1. \`POST /v1/register\` gives you an API key. No email or other details needed.
2. Send it as \`Authorization: Bearer <key>\` on every other request.

Each account has its own keys and can store 10 MiB in at most 10,000 keys. One value can be up to 256 KiB.
The API key is shown once and can't be recovered, so keep it safe.

Numbers are stored as 64-bit floats, as in JavaScript. Send larger or more precise ones as strings.
A request body over 512 KiB gets a 413 with an empty body.`;

export const docs = openapi({
  // The docs page loads this from a CDN, by default whatever is the latest.
  scalar: { version: "1.89.0" },
  documentation: {
    info: { title: "kv", version: "1.0.0", description: DESCRIPTION },
    servers: [{ url: "/" }],
    components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer" } } },
  },
});
