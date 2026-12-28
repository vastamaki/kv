import { Elysia } from "elysia";
import { deletedResponses, errors } from "../../lib/schemas";
import { authenticated, secured } from "../../plugins/auth";
import { parseEntry } from "./body";
import { EntryModel } from "./model";
import * as service from "./service";

export const entries = new Elysia({ prefix: "/v1/kv", tags: ["Key-value"], detail: secured })
  .use(authenticated)
  .get("", ({ keyHash, query }) => service.listEntries(keyHash, query), {
    detail: { summary: "List keys", description: "In byte order, without values.", operationId: "listKeys" },
    query: EntryModel.list,
    response: { 200: EntryModel.page, ...errors(400, 401) },
  })
  .get("/:key", ({ keyHash, params }) => service.getEntry(keyHash, params.key), {
    detail: { summary: "Get a value", operationId: "getValue" },
    params: EntryModel.params,
    response: { 200: EntryModel.entry, ...errors(400, 401, 404) },
  })
  .put("/:key", ({ keyHash, params, body }) => service.putEntry(keyHash, params.key, body), {
    parse: [parseEntry, "json"],
    detail: {
      summary: "Set a value",
      description: "Creates the key or replaces its value and expiry.",
      operationId: "putValue",
    },
    params: EntryModel.params,
    body: EntryModel.put,
    response: { 200: EntryModel.meta, ...errors(400, 401, 413, 507) },
  })
  .delete(
    "/:key",
    async ({ keyHash, params, set }) => {
      await service.deleteEntry(keyHash, params.key);
      set.status = 204;
    },
    {
      detail: { summary: "Delete a key", operationId: "deleteKey", responses: deletedResponses(400, 401, 404) },
      params: EntryModel.params,
    },
  );
