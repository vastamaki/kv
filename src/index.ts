import { app } from "./app";
import { closeDb, runMigrations } from "./db";
import { env } from "./env";
import { isUnavailable } from "./lib/errors";
import { sweepAll } from "./modules/entries/service";

let sweeper: Timer | undefined;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    clearInterval(sweeper);
    if (app.server) await app.stop();
    await closeDb();
    process.exit(0);
  });
}

// Wait for a database that is down or failing over. Exiting would leave it to
// Kubernetes, which restarts less and less often.
for (;;) {
  try {
    await runMigrations(process.env.MIGRATIONS_DIR ?? `${import.meta.dir}/../drizzle`);
    break;
  } catch (error) {
    if (!isUnavailable(error)) throw error;
    console.error("The database is unavailable, trying again in 2 s:", error);
    await Bun.sleep(2000);
  }
}
app.listen(env.PORT);
console.log(`Listening on ${app.server?.url}`);

sweeper = setInterval(async () => {
  try {
    const n = await sweepAll();
    if (n) console.log(`Deleted ${n} expired entries`);
  } catch (error) {
    console.error("Sweep failed", error);
  }
}, 60_000);
