import { Elysia } from "elysia";
import { ApiError } from "../lib/errors";

/** Turns everything thrown into `{ error, message }`. */
export const errorHandler = new Elysia({ name: "error-handler" }).onError(
  { as: "global" },
  ({ error, code, status }) => {
    if (error instanceof ApiError) return status(error.status, { error: error.code, message: error.message });
    switch (code) {
      case "VALIDATION": {
        if (error.type === "response") break;
        const [problem] = error.all;
        const where = `${error.type}${problem && "path" in problem ? problem.path.replaceAll("/", ".") : ""}`;
        const what = problem && "message" in problem ? problem.message : "Invalid value";
        return status(400, { error: "invalid_request", message: `${where}: ${what}` });
      }
      case "PARSE":
        return status(400, { error: "invalid_request", message: "The body is not valid JSON." });
      case "NOT_FOUND":
        return status(404, { error: "no_such_route", message: "See /openapi for the documentation." });
    }
    console.error(error);
    return status(500, { error: "internal", message: "Something went wrong." });
  },
);
