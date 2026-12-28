import { Elysia, t } from "elysia";
import { authenticated, secured } from "../plugins/auth";
import * as accounts from "../services/accounts";
import { deletedResponses, errors, integer, Time } from "./schemas";

const ApiKeyResult = t.Object({
  accountId: t.String({ format: "uuid" }),
  apiKey: t.String({ description: "Shown only this once. It can't be recovered if lost." }),
});

export const registerRoutes = new Elysia().post("/v1/register", () => accounts.register(), {
  detail: {
    summary: "Create an account and get its API key",
    operationId: "register",
    tags: ["Account"],
    security: [],
  },
  response: { 200: ApiKeyResult, ...errors(429, 503) },
});

export const accountRoutes = new Elysia({ prefix: "/v1/account", tags: ["Account"], detail: secured })
  .use(authenticated)
  .get("", ({ keyHash }) => accounts.getAccount(keyHash), {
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
  .post("/rotate-key", ({ keyHash }) => accounts.rotateApiKey(keyHash), {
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
      await accounts.deleteAccount(keyHash);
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
