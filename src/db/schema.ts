import { type SQL, sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// Byte order whatever the database's locale is, so prefix ranges use the primary key.
const keyText = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });

/** Names of the constraints that enforce the limits. */
export const MAX_BYTES_CHECK = "accounts_max_bytes_check";
export const MAX_KEYS_CHECK = "accounts_max_keys_check";

// usedBytes and usedKeys are kept by a trigger on entries (see the usage_trigger
// migration). The checks make a write that goes over a limit fail as a whole.
export const accounts = pgTable(
  "accounts",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    keyHash: text("key_hash").notNull().unique(),
    usedBytes: bigint("used_bytes", { mode: "number" }).notNull().default(0),
    usedKeys: integer("used_keys").notNull().default(0),
    maxBytes: bigint("max_bytes", { mode: "number" }).notNull().default(10_485_760),
    maxKeys: integer("max_keys").notNull().default(10_000),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(MAX_BYTES_CHECK, sql`${t.usedBytes} <= ${t.maxBytes}`),
    check(MAX_KEYS_CHECK, sql`${t.usedKeys} <= ${t.maxKeys}`),
  ],
);

export const entries = pgTable(
  "entries",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    key: keyText().notNull(),
    /** The value as JSON text. Not jsonb, which reorders object keys and rejects \u0000. */
    value: text().notNull(),
    bytes: integer()
      .notNull()
      .generatedAlwaysAs((): SQL => sql`octet_length(${entries.key}) + octet_length(${entries.value})`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.key] }),
    index("entries_expires_at_idx").on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
  ],
);
