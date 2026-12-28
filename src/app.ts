import { Elysia } from "elysia";
import { docs } from "./plugins/docs";
import { errorHandler } from "./plugins/errors";
import { accountRoutes, registerRoutes } from "./routes/accounts";
import { entryRoutes, MAX_BODY_BYTES } from "./routes/entries";

export const app = new Elysia({ serve: { maxRequestBodySize: MAX_BODY_BYTES } })
  .use(errorHandler)
  .use(docs)
  .get("/", ({ redirect }) => redirect("/openapi"), { detail: { hide: true } })
  .get("/healthz", () => "ok", { detail: { hide: true } })
  .use(registerRoutes)
  .use(accountRoutes)
  .use(entryRoutes);
