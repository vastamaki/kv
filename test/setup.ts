import { SQL } from "bun";

const base = process.env.TEST_DATABASE_URL ?? "postgres://kv:kv@localhost:5439/kv";
const url = new URL(base);
url.pathname = "/kv_test";

const admin = new SQL(base, { max: 1 });
await admin`drop database if exists kv_test with (force)`;
await admin`create database kv_test`;
await admin.close();

process.env.DATABASE_URL = url.href;
process.env.QUERY_TIMEOUT_MS = "1000";
process.env.MAX_ACCOUNTS = "50";

const { runMigrations } = await import("../src/db");
// at the same time, like two replicas starting together
await Promise.all([1, 2].map(() => runMigrations(`${import.meta.dir}/../drizzle`)));
