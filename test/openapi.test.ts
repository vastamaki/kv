import { expect, test } from "bun:test";
import { call } from "./helpers";

test("the OpenAPI spec covers every endpoint", async () => {
  const { json } = await call("GET", "/openapi/json");
  expect(json.openapi).toStartWith("3.");
  const operations = Object.values(json.paths as Record<string, Record<string, { operationId: string }>>)
    .flatMap((path) => Object.values(path))
    .map((operation) => operation.operationId);
  expect(operations.sort()).toEqual(
    ["deleteAccount", "deleteKey", "getAccount", "getValue", "listKeys", "putValue", "register", "rotateApiKey"].sort(),
  );
  expect(json.paths["/v1/kv/{key}"].get.security).toEqual([{ apiKey: [] }]);
  expect(json.paths["/v1/register"].post.security).toEqual([]);
  expect(json.paths["/v1/kv/{key}"].delete.responses["204"]).toEqual({ description: "Deleted" });
  const { content } = json.paths["/v1/kv/{key}"].put.requestBody;
  expect(Object.keys(content)).toEqual(["application/json"]);
  expect(content["application/json"].schema.properties.ttlSeconds).toMatchObject({ type: "number", multipleOf: 1 });
  expect(json.paths["/v1/kv"].get.parameters.find((p: { name: string }) => p.name === "limit").schema).toEqual({
    type: "number",
    multipleOf: 1,
    minimum: 1,
    maximum: 1000,
    default: 100,
  });
  for (const path of Object.values(json.paths as Record<string, Record<string, { responses: object }>>)) {
    for (const { responses } of Object.values(path)) {
      expect(responses).toMatchObject({
        429: { content: { "text/plain": {} } },
        503: { content: { "application/json": {} } },
      });
    }
  }
});
