import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentEnvironment } from "@tangle-network/agent-interface/environment-provider";
import { createBridgeSandboxProvider, type BridgeSandbox, type BridgeSandboxVendor } from "../src/sandbox/index.js";

/**
 * A Bridge from cli-bridge #574 on answers plain `/health` as liveness: a backend no
 * probe has reached reads `unknown`. Readiness moved to `/health?ready=1`. Box create
 * must wait on readiness, so a fresh Bridge whose rows are still `unknown` on plain
 * `/health` does not fail the create. The stand-in answers over a real listener.
 */
describe("box create reads Bridge readiness", () => {
  let server: Server | undefined;
  let environment: AgentEnvironment | undefined;

  afterEach(async () => {
    await environment?.destroy?.().catch(() => undefined);
    environment = undefined;
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
    server = undefined;
  });

  it("creates the box when plain /health reads the backend unknown and ?ready=1 reads it ready", async () => {
    const reads: Array<{ url: string; authorized: boolean }> = [];
    server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://bridge.invalid");
      if (url.pathname !== "/health") {
        response.writeHead(404).end();
        return;
      }
      reads.push({ url: request.url ?? "", authorized: /^Bearer [0-9a-f]{64}$/u.test(request.headers.authorization ?? "") });
      const ready = url.searchParams.get("ready") === "1";
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        status: "ok",
        backends: [
          ready
            ? { name: "claude", state: "ready", version: "2.1.0", probed_at: new Date().toISOString(), cached: false }
            : { name: "claude", state: "unknown", detail: "no probe yet; read /health?ready=1 to measure", cached: true },
        ],
      }));
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const sandbox: BridgeSandbox = {
      id: "readiness-box",
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      spawn: async () => undefined,
      read: async () => "",
      write: async () => undefined,
      endpoint: async () => ({ url: `http://127.0.0.1:${port}/` }),
      status: async () => "running" as const,
      destroy: async () => undefined,
    };
    const vendor: BridgeSandboxVendor = {
      name: "readiness-stand-in",
      support: { environment: false, image: false, resources: false, egress: [] },
      create: async () => sandbox,
      connect: async () => null,
      list: async () => [],
    };
    const provider = createBridgeSandboxProvider({ vendor, router: { key: "unused-without-a-turn" }, readyTimeoutMs: 5_000 });

    environment = await provider.create({ profile: { name: "readiness", harness: "claude-code" } });

    expect(environment.id).toBe("readiness-box");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((read) => read.url === "/health?ready=1" && read.authorized)).toBe(true);
  });
});
