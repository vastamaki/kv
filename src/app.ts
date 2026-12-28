import { Elysia } from "elysia";
import { accounts } from "./modules/accounts";
import { entries } from "./modules/entries";
import { MAX_VALUE_BYTES } from "./modules/entries/model";
import { docs } from "./plugins/docs";
import { errorHandler } from "./plugins/errors";

export const app = new Elysia({ serve: { maxRequestBodySize: 2 * MAX_VALUE_BYTES } })
  .use(errorHandler)
  .use(docs)
  .get("/", ({ redirect }) => redirect("/openapi"), { detail: { hide: true } })
  .get("/healthz", () => "ok", { detail: { hide: true } })
  .use(accounts)
  .use(entries);
