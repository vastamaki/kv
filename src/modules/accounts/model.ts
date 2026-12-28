import { t } from "elysia";
import { integer, Time } from "../../lib/schemas";

const accountId = t.String({ format: "uuid" });

export const AccountModel = {
  apiKey: t.Object({
    accountId,
    apiKey: t.String({ description: "Shown only this once. It can't be recovered if lost." }),
  }),
  rotateHeaders: t.Object({
    "idempotency-key": t.Optional(t.String({ format: "uuid", description: "A random UUID, new for every rotation." })),
  }),
  account: t.Object({
    accountId,
    createdAt: Time,
    usedBytes: integer(),
    maxBytes: integer(),
    usedKeys: integer(),
    maxKeys: integer(),
  }),
} as const;
