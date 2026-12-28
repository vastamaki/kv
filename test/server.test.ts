import { expect, test } from "bun:test";
import type { Socket } from "bun";

// Tests the built bundle, as in the image. It runs as its own process, connected through a proxy that can go
// silent on open connections, like a node that dropped off the network.
type Side = { peer?: Socket<Side>; pending: Buffer[]; dead: boolean };

function startProxy(target: URL) {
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
    port: 0,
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

test("the bundle validates, and recovers when open database connections go silent", async () => {
  await Bun.$`bun run build`.cwd(`${import.meta.dir}/..`).quiet();
  const target = new URL(process.env.DATABASE_URL as string);
  const proxy = startProxy(target);
  const viaProxy = new URL(target);
  viaProxy.hostname = "127.0.0.1";
  viaProxy.port = String(proxy.port);

  const port = 38_471;
  const server = Bun.spawn(["bun", "dist/index.js"], {
    cwd: `${import.meta.dir}/..`,
    env: {
      ...process.env,
      DATABASE_URL: viaProxy.href,
      PORT: String(port),
      MIGRATIONS_DIR: "drizzle",
      MAX_ACCOUNTS: "1000",
    },
    stdout: "ignore",
  });
  const url = `http://localhost:${port}`;
  try {
    for (let i = 0; i < 100; i++) {
      if (
        await fetch(`${url}/healthz`).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await Bun.sleep(50);
    }
    const { apiKey } = (await (await fetch(`${url}/v1/register`, { method: "POST" })).json()) as { apiKey: string };
    const headers = { authorization: `Bearer ${apiKey}` };
    expect((await fetch(`${url}/v1/kv?limit=0`, { headers })).status).toBe(400);
    const get = () => fetch(`${url}/v1/account`, { headers });
    expect((await get()).status).toBe(200);

    proxy.silenceOpenConnections();
    expect((await get()).status).toBe(503);
    expect((await get()).status).toBe(200);

    proxy.stop(); // connections closed, new ones refused
    expect((await get()).status).toBe(503);
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  } finally {
    server.kill("SIGKILL");
    proxy.stop();
  }
}, 20_000);
