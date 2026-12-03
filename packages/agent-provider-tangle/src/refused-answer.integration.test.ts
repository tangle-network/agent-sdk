import { createServer } from "node:http";
import { afterEach, expect, it } from "vitest";
import { Sandbox } from "@tangle-network/sandbox";
import { createTangleProvider } from "./index.js";

/**
 * real-work-benchmark-20261202b, 18:29Z: Runtime aborted three creates at its own bound and kept
 * no status, body or request id for any of them, and it abandoned a stopped box after the first
 * 503 its host answered with Retry-After. Both answers reached the Sandbox SDK; this provider
 * dropped them. Every call here is the real SDK over HTTP to a local Sandbox API that refuses.
 */

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())); });

const catalog = {
  backends: [{
    type: "opencode", name: "OpenCode", description: "fixture",
    callerCredentialOnly: false,
    capabilities: {
      streaming: true, toolUse: true, reasoning: true, multimodal: false,
      imageInput: false, contextWindow: 128_000, mcp: true, sessions: true,
      configurable: true, interactions: [],
    },
  }],
  timestamp: new Date(0).toISOString(),
};

/** A Sandbox API whose host refuses every create and lookup with 503, Retry-After and a request id. */
async function refusingHost(onCreateRetry?: () => void) {
  const hits = { create: 0, get: 0 };
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://fixture").pathname;
    response.setHeader("content-type", "application/json");
    if (path === "/v1/backends") { response.end(JSON.stringify(catalog)); return; }
    if (path.endsWith("/capabilities")) { response.writeHead(404); response.end("{}"); return; }
    const create = request.method === "POST" && path === "/v1/sandboxes";
    const n = create ? ++hits.create : ++hits.get;
    response.writeHead(503, {
      "retry-after": "1",
      "x-request-id": `req-${create ? "create" : "get"}-${n}`,
    });
    response.end(JSON.stringify({ error: { code: "UNAVAILABLE", message: "host booting; memory committed", retryable: true } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve, reject) => { server.closeAllConnections(); server.close((error) => error ? reject(error) : resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing HTTP fixture address");
  const provider = createTangleProvider({
    client: new Sandbox({
      baseUrl: `http://127.0.0.1:${address.port}`,
      apiKey: "fixture-key",
      onTiming: (event) => {
        if (event.name === "sdk.retry" && event.path === "/v1/sandboxes" && event.status === 503) onCreateRetry?.();
      },
    }),
  });
  return { hits, provider };
}

/** Every object on the error's `cause` chain, so a test can find the link that answered. */
function causes(error: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  for (let link = error, depth = 0; typeof link === "object" && link !== null && depth < 8; depth++) {
    chain.push(link as Record<string, unknown>);
    link = (link as { cause?: unknown }).cause;
  }
  return chain;
}

it("a create the caller aborts rejects with the host's last answer as its cause", async () => {
  let markRetry!: () => void;
  const retryStarted = new Promise<void>((resolve) => { markRetry = resolve; });
  const { hits, provider } = await refusingHost(markRetry);
  const controller = new AbortController();
  const created = provider.create({ profile: { name: "worker", harness: "opencode" }, signal: controller.signal });
  const failure = created.then(() => undefined, (error: unknown) => error);
  // The real SDK emits sdk.retry after it has parsed the refusal and before sleeping for Retry-After.
  await Promise.race([
    retryStarted,
    failure.then((cause) => { throw new Error("Create ended before the SDK observed the host's 503", { cause }); }),
  ]);
  controller.abort(new Error("runtime create bound"));
  const error = await failure;
  expect(error).toBeDefined();
  const answered = causes(error).find((link) => link.status === 503);
  expect(answered, String(error)).toMatchObject({ status: 503, requestId: "req-create-1", retryAfterMs: 1_000 });
  expect(hits.create).toBe(1);
}, 30_000);

it("a lookup with retry attempts 1 sends one request and returns its 503 with Retry-After", async () => {
  const { hits, provider } = await refusingHost();
  const error = await provider.get!("sandbox-booting", { retry: { attempts: 1 } }).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(hits.get).toBe(1);
  const answered = causes(error).find((link) => link.status === 503);
  expect(answered, String(error)).toMatchObject({ status: 503, requestId: "req-get-1", retryAfterMs: 1_000 });
}, 30_000);

it("an abort is not held by a create the host never answers", async () => {
  const server = createServer((request) => {
    const path = new URL(request.url!, "http://fixture").pathname;
    if (path === "/v1/backends") return void request.socket.end(
      `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${JSON.stringify(catalog)}`,
    );
    // Every other request is held open: the host never answers the create.
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing HTTP fixture address");
  const provider = createTangleProvider({
    client: new Sandbox({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "fixture-key" }),
  });
  const controller = new AbortController();
  const failure = provider.create({ profile: { name: "worker", harness: "opencode" }, signal: controller.signal })
    .then(() => undefined, (error: unknown) => error);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const abortedAt = Date.now();
  controller.abort(new Error("runtime create bound"));
  const error = await failure;
  expect(error).toBeDefined();
  // The abort returned in well under the 1 s the old wait allowed, with nothing answered to carry.
  expect(Date.now() - abortedAt).toBeLessThan(500);
}, 30_000);
