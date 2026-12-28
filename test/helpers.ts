import { expect } from "bun:test";
import { app } from "../src/app";

/** Calls the app in-process. */
export async function call(method: string, path: string, apiKey?: string, body?: unknown, headers = {}) {
  const response = await app.handle(
    new Request(`http://kv.test${path}`, {
      method,
      headers: {
        ...headers,
        ...(apiKey && { authorization: `Bearer ${apiKey}` }),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  // biome-ignore lint/suspicious/noExplicitAny: tests read whatever comes back
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, json, text };
}

export async function register(): Promise<string> {
  const { status, json } = await call("POST", "/v1/register");
  expect(status).toBe(200);
  return json.apiKey;
}

export const usage = async (apiKey: string) => {
  const { json } = await call("GET", "/v1/account", apiKey);
  return [json.usedKeys, json.usedBytes];
};
