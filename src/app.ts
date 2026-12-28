import { Elysia } from "elysia";
import { accounts } from "./modules/accounts";
import { entries } from "./modules/entries";
import { MAX_BODY_BYTES } from "./modules/entries/model";
import { docs } from "./plugins/docs";
import { errorHandler } from "./plugins/errors";

export const app = new Elysia({
  // The proxy limits registrations by path, so there must be only one.
  strictPath: true,
  serve: { maxRequestBodySize: MAX_BODY_BYTES },
})
  .use(errorHandler)
  .use(docs)
  .get("/", ({ redirect }) => redirect("/openapi"), { detail: { hide: true } })
  .get("/healthz", () => "ok", { detail: { hide: true } })
  .use(accounts)
  .use(entries);
