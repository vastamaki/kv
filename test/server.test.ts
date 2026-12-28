import { beforeAll, expect, test } from "bun:test";
import { type Socket, SQL } from "bun";
import { sql } from "drizzle-orm";
import { query } from "../src/db";
import { hashApiKey } from "../src/lib/api-key";
import { isConnectionLost, isUnavailable } from "../src/lib/errors";

// Tests the built bundle, as in the image. It runs as its own process, connected through a proxy that can go
// silent on open connections, like a node that dropped off the network.
type Side = { peer?: Socket<Side>; pending: Buffer[]; dead: boolean };

function startProxy(target: URL, port = 0) {
  const sides = new Set<Side>();
  const relay = {
    data(socket: Socket<Side>, chunk: Buffer) {
      if (socket.data.dead) return;
      if (socket.data.peer) socket.data.peer.write(chunk);
      else socket.data.pending.push(Buffer.from(chunk));
    },
    close(socket: Socket<Side>) {
      if (!socket.data.dead) socket.data.peer?.end();
    },
  };
  const server = Bun.listen<Side>({
    hostname: "127.0.0.1",
    port,
    socket: {
      ...relay,
      async open(socket) {
        const side: Side = { pending: [], dead: false };
        socket.data = side;
        sides.add(side);
        const up: Side = { peer: socket, pending: [], dead: false };
        sides.add(up);
        side.peer = await Bun.connect<Side>({
          hostname: target.hostname,
          port: Number(target.port),
          data: up,
          socket: relay,
        });
        for (const chunk of side.pending.splice(0)) side.peer.write(chunk);
      },
    },
  });
  return {
    port: server.port,
    silenceOpenConnections: () => {
      for (const side of sides) side.dead = true;
    },
    stop: () => server.stop(true),
  };
}

type Proxy = ReturnType<typeof startProxy>;

/** Runs the bundle against the test database, through a proxy. */
async function withServer(port: number, test: (url: string, proxy: Proxy) => Promise<void>, databaseUp = true) {
  const target = new URL(process.env.DATABASE_URL as string);
  const proxy = startProxy(target);
  const viaProxy = new URL(target);
  viaProxy.hostname = "127.0.0.1";
  viaProxy.port = String(proxy.port);
  if (!databaseUp) proxy.stop();
  const server = Bun.spawn(["bun", "dist/index.js"], {
    cwd: `${import.meta.dir}/..`,
    env: {
      ...process.env,
      DATABASE_URL: viaProxy.href,
      PORT: String(port),
      MIGRATIONS_DIR: "drizzle",
      MAX_ACCOUNTS: "1000",
      QUERY_TIMEOUT_MS: "1000",
    },
    stdout: "ignore",
    stderr: databaseUp ? "inherit" : "ignore",
  });
  const url = `http://localhost:${port}`;
  try {
    if (databaseUp) await healthy(url);
    await test(url, proxy);
  } finally {
    server.kill("SIGKILL");
    proxy.stop();
  }
}

async function healthy(url: string) {
  for (let i = 0; i < 100; i++) {
    const ok = await fetch(`${url}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    await Bun.sleep(50);
  }
  throw new Error("the server didn't start");
}

const register = async (url: string) =>
  ((await (await fetch(`${url}/v1/register`, { method: "POST" })).json()) as { apiKey: string }).apiKey;

beforeAll(async () => {
  await Bun.$`bun run build`.cwd(`${import.meta.dir}/..`).quiet();
});

test("the bundle validates, and recovers when open database connections go silent", async () => {
  await withServer(38_471, async (url, proxy) => {
    const headers = { authorization: `Bearer ${await register(url)}` };
    expect((await fetch(`${url}/v1/kv?limit=0`, { headers })).status).toBe(400);
    const get = () => fetch(`${url}/v1/account`, { headers });
    expect((await get()).status).toBe(200);

    proxy.silenceOpenConnections();
    expect((await get()).status).toBe(503);
    expect((await get()).status).toBe(200);

    proxy.stop(); // connections closed, new ones refused
    expect((await get()).status).toBe(503);
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
}, 20_000);

test("a blocked account doesn't take the database's connections", async () => {
  await withServer(38_472, async (url) => {
    const put = (apiKey: string) =>
      fetch(`${url}/v1/kv/k`, {
        method: "PUT",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          value: Math.random()
            .toString()
            .padEnd(1 + Math.random() * 30, "x"),
        }),
      }).then((r) => r.status);
    const blocked = await register(url);
    const admin = new SQL(process.env.DATABASE_URL as string, { max: 2 });
    const backends = async () =>
      (
        await admin`select count(*)::int as n from pg_stat_activity where datname = 'kv_test' and pid <> pg_backend_pid()
        and wait_event_type = 'Lock'`
      )[0].n as number;
    try {
      await admin.begin(async (tx) => {
        await tx`select 1 from accounts where key_hash = ${hashApiKey(blocked)} for update`;
        const results: Promise<number>[] = [];
        for (let i = 0; i < 30; i++) {
          results.push(put(blocked));
          await Bun.sleep(100);
          expect(await backends()).toBeLessThanOrEqual(10);
        }
        expect(new Set(await Promise.all(results))).toEqual(new Set([503]));
        expect(await backends()).toBe(0); // nothing keeps running after its request was answered
      });
      expect(await put(blocked)).toBe(200);
    } finally {
      await admin.close();
    }
  });
}, 20_000);

test("the server waits for a database that is down when it starts", async () => {
  await withServer(
    38_473,
    async (url, proxy) => {
      await Bun.sleep(700);
      const back = startProxy(new URL(process.env.DATABASE_URL as string), proxy.port);
      try {
        await healthy(url);
        expect(await register(url)).toStartWith("kv_");
      } finally {
        back.stop();
      }
    },
    false,
  );
}, 20_000);

test("Postgres itself ends abandoned connections, transactions and statements", async () => {
  const settings = await query((db) =>
    db.execute<{ name: string; setting: string }>(sql`select name, setting from pg_settings where name in
      ('statement_timeout', 'lock_timeout', 'idle_session_timeout', 'idle_in_transaction_session_timeout',
       'tcp_keepalives_idle', 'tcp_user_timeout')`),
  );
  expect(Object.fromEntries([...settings].map((s) => [s.name, s.setting]))).toEqual({
    statement_timeout: "2400",
    lock_timeout: "1200",
    idle_session_timeout: "120000",
    idle_in_transaction_session_timeout: "10000",
    tcp_keepalives_idle: "30",
    tcp_user_timeout: "60000",
  });
});

test("running out of connections is a 503, a broken query isn't", () => {
  const error = (errno: string) => new Error("query failed", { cause: Object.assign(new Error(), { errno }) });
  expect(["53300", "57014", "55P03", "57P01", "40P01"].map((code) => isUnavailable(error(code)))).toEqual(
    Array(5).fill(true),
  );
  expect(isUnavailable(error("42703"))).toBe(false);
  expect(isConnectionLost(error("53300"))).toBe(false);
});
