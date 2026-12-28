import { Elysia } from "elysia";
import { deletedResponses, errors } from "../../lib/schemas";
import { authenticated, secured } from "../../plugins/auth";
import { AccountModel } from "./model";
import * as service from "./service";

export const accounts = new Elysia({ prefix: "/v1", tags: ["Account"], detail: secured })
  .post("/register", () => service.register(), {
    detail: { summary: "Create an account and get its API key", operationId: "register", security: [] },
    response: { 200: AccountModel.apiKey, ...errors(429, 503) },
  })
  // applies to the routes below only
  .use(authenticated)
  .get("/account", ({ keyHash }) => service.getAccount(keyHash), {
    detail: { summary: "Usage and limits", operationId: "getAccount" },
    response: { 200: AccountModel.account, ...errors(401) },
  })
  .post("/account/rotate-key", ({ keyHash }) => service.rotateApiKey(keyHash), {
    detail: {
      summary: "Replace the API key",
      description: "The old key stops working at once.",
      operationId: "rotateApiKey",
    },
    response: { 200: AccountModel.apiKey, ...errors(401) },
  })
  .delete(
    "/account",
    async ({ keyHash, set }) => {
      await service.deleteAccount(keyHash);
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
