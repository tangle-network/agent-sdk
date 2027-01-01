import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { createCliBridgeProvider } from "../src/index.js";
import { createBridgeSandboxProvider, type BridgeSandbox } from "../src/sandbox/index.js";

const servers: Server[] = [];

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
});

it("requests to a Bridge or a box do not follow redirects", async () => {
  const elsewhere: string[] = [];
  const other = await listen((request, response) => {
    elsewhere.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ok", backends: [{ name: "claude-code", state: "ready" }] }));
  });
  const box = await listen((request, response) => {
    response.writeHead(307, { location: `${other}${request.url}` }).end();
  });
  // A gateway that redirects only while its box starts.
  let asked = 0;
  const starting = await listen((request, response) => {
    asked += 1;
    if (asked === 1) response.writeHead(307, { location: `${other}${request.url}` }).end();
    else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ok", backends: [{ name: "claude-code", state: "ready" }] }));
  });
  const settled = (work: Promise<unknown>) => work.then(() => "no error", (error: unknown) => (error as Error).message);
  const profile = { name: "redirects", harness: "claude-code" as const, model: { default: "zai/glm-5.3" } };

  // The box's readiness, asked through the vendor's address.
  let destroyed = 0;
  const sandbox = (url: string): BridgeSandbox => ({
    id: "redirecting-box",
    exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    spawn: async () => undefined,
    read: async () => "",
    write: async () => undefined,
    endpoint: async () => ({ url }),
    status: async () => "running",
    destroy: async () => { destroyed += 1; },
  });
  const createAt = (url: string, readyTimeoutMs: number) => settled(createBridgeSandboxProvider({
    vendor: {
      name: "redirecting-stand-in",
      support: { environment: false, image: false, resources: false, egress: [] },
      create: async () => sandbox(url),
      connect: async () => null,
      list: async () => [],
    },
    router: { key: "unused-without-a-turn" },
    readyTimeoutMs,
  }).create({ profile }));
  const create = await createAt(box, 1_200);
  expect(await createAt(starting, 20_000)).toBe("no error");

  // A turn's POST, asked of a Bridge directly, with this package's own fetch and with the caller's.
  const turns: string[] = [];
  for (const own of [{}, { fetch: globalThis.fetch }]) {
    const environment = await createCliBridgeProvider({ baseUrl: box, ...own }).create({ profile });
    turns.push(await settled((async () => {
      for await (const _event of environment.stream({ prompt: "hello" })) { /* read to the end */ }
    })()));
  }

  expect(elsewhere).toEqual([]);
  for (const message of [create, ...turns]) expect(message).toContain("answered with a redirect");
  expect(destroyed).toBe(1);
});
