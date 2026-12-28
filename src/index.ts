import { app } from "./app";
import { closeDb, runMigrations } from "./db";
import { env } from "./env";
import { sweepExpired } from "./modules/entries/service";

await runMigrations(process.env.MIGRATIONS_DIR ?? `${import.meta.dir}/../drizzle`);
app.listen(env.PORT);
console.log(`Listening on ${app.server?.url}`);

const sweeper = setInterval(async () => {
  try {
    const n = await sweepExpired();
    if (n) console.log(`Deleted ${n} expired entries`);
  } catch (error) {
    console.error("Sweep failed", error);
  }
}, 60_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    clearInterval(sweeper);
    await app.stop();
    await closeDb();
    process.exit(0);
  });
}
