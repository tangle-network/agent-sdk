import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Sandbox } from "@tangle-network/sandbox";
import { expect, it, vi } from "vitest";
import { createSandboxMcpServer } from "../src/index.js";

it("negotiates all six tools, refuses uncapped execution, and allows cleanup", async () => {
  const box = {
    id: "test-sandbox", metadata: { createdBy: "@tangle-network/sandbox-mcp" },
    getSpendCap: vi.fn().mockResolvedValue({ maxSpendUsd: 1 }),
    write: vi.fn().mockResolvedValue({}), read: vi.fn().mockResolvedValue("hello"),
    exec: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "hello", stderr: "" }),
    prompt: vi.fn().mockResolvedValue({ success: true, status: "success", response: "hello" }),
    delete: vi.fn().mockResolvedValue({ outcome: "destroyed" }),
  };
  const sdk = { create: vi.fn().mockResolvedValue(box), get: vi.fn().mockResolvedValue(box) };
  const server = createSandboxMcpServer(sdk as unknown as Sandbox);
  const client = new Client({ name: "test-client", version: "1" });
  const [consumer, provider] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(provider), client.connect(consumer)]);
  try {
    expect((await client.listTools()).tools).toHaveLength(6);
    const requestId = "c8e2f347-0a23-42c1-97d0-4efbe0ac1e5c";
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ref = { sandboxId: box.id, maxSpendUsd: 1 };
    expect((await call("sandbox_create", { requestId, maxSpendUsd: 1, agent: "codex" })).isError).toBe(false);
    expect(sdk.create).toHaveBeenCalledWith(expect.objectContaining({ maxSpendUsd: 1, ownerContext: "isolated", idempotencyKey: requestId, backend: { type: "codex" } }));
    expect((await call("sandbox_write", { ...ref, path: "x", content: "hello" })).isError).toBe(false);
    expect((await call("sandbox_exec", { ...ref, command: "cat x" })).isError).toBe(false);
    expect((await call("sandbox_read", { ...ref, path: "x" })).content).toEqual([{ type: "text", text: "hello" }]);
    expect((await call("sandbox_run_agent", { ...ref, prompt: "Read x" })).isError).toBe(false);
    for (const cap of [null, 2]) {
      box.getSpendCap.mockResolvedValue({ maxSpendUsd: cap });
      expect((await call("sandbox_exec", { ...ref, command: "cat x" })).isError).toBe(true);
    }
    expect(box.exec).toHaveBeenCalledTimes(1);
    expect((await call("sandbox_delete", ref)).isError).toBe(false);
    expect(box.delete).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await server.close();
  }
});
