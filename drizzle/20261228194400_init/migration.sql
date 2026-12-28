CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"key_hash" text NOT NULL UNIQUE,
	"used_bytes" bigint DEFAULT 0 NOT NULL,
	"used_keys" integer DEFAULT 0 NOT NULL,
	"max_bytes" bigint DEFAULT 10485760 NOT NULL,
	"max_keys" integer DEFAULT 10000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_max_bytes_check" CHECK ("used_bytes" <= "max_bytes"),
	CONSTRAINT "accounts_max_keys_check" CHECK ("used_keys" <= "max_keys")
);
--> statement-breakpoint
CREATE TABLE "entries" (
	"account_id" uuid,
	"key" text COLLATE "C",
	"value" text NOT NULL,
	"bytes" integer GENERATED ALWAYS AS (octet_length("entries"."key") + octet_length("entries"."value")) STORED NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "entries_pkey" PRIMARY KEY("account_id","key")
);
--> statement-breakpoint
CREATE INDEX "entries_expires_at_idx" ON "entries" ("expires_at") WHERE "expires_at" is not null;--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;