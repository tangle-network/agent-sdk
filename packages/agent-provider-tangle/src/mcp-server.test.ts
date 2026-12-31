import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SandboxError, type Sandbox } from "sandbox-mcp-sdk";
import { expect, it, vi } from "vitest";
import { createSandboxMcpServer } from "./mcp-server.js";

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

it("sets the idle limit itself and says what a forgotten sandbox costs", async () => {
  const box = { id: "test-sandbox", getSpendCap: vi.fn().mockResolvedValue({ maxSpendUsd: 1 }) };
  const create = vi.fn().mockResolvedValue(box);
  const server = createSandboxMcpServer({ create } as unknown as Sandbox);
  const client = new Client({ name: "test-client", version: "1" });
  const [consumer, provider] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(provider), client.connect(consumer)]);
  const start = (args: Record<string, unknown>) => client.callTool({
    name: "sandbox_create", arguments: { requestId: "c8e2f347-0a23-42c1-97d0-4efbe0ac1e5c", maxSpendUsd: 1, ...args },
  });
  try {
    const tool = (await client.listTools()).tools.find(({ name }) => name === "sandbox_create");
    expect(tool?.description).toMatch(/idleMinutes without work: 5 unless you set it.*running command.*billing, up to maxSpendUsd.*stopped sandbox bills nothing/);
    await start({});
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ idleTimeoutSeconds: 300 }));
    await start({ idleMinutes: 45 });
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ idleTimeoutSeconds: 2700 }));
    expect((await start({ idleMinutes: 0 })).isError).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
  } finally {
    await client.close();
    await server.close();
  }
});

it("gives a build minutes, says what to do at the limit, and runs longer work in the background", async () => {
  const box = {
    id: "test-sandbox", metadata: { createdBy: "@tangle-network/sandbox-mcp" },
    getSpendCap: vi.fn().mockResolvedValue({ maxSpendUsd: 1 }),
    exec: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }),
    process: { spawn: vi.fn().mockResolvedValue({ pid: 7 }) },
  };
  const server = createSandboxMcpServer({ get: vi.fn().mockResolvedValue(box) } as unknown as Sandbox);
  const client = new Client({ name: "test-client", version: "1" });
  const [consumer, provider] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(provider), client.connect(consumer)]);
  const exec = async (args: Record<string, unknown>) => {
    const answer = await client.callTool({ name: "sandbox_exec", arguments: { sandboxId: box.id, maxSpendUsd: 1, command: "npm ci", ...args } });
    return { isError: answer.isError, text: (answer.content as { text: string }[])[0]!.text };
  };
  try {
    const tool = (await client.listTools()).tools.find(({ name }) => name === "sandbox_exec");
    expect(tool?.description).toMatch(/300 unless you set it, 600 at most.*background/);

    await exec({});
    expect(box.exec).toHaveBeenLastCalledWith("npm ci", expect.objectContaining({ timeoutMs: 300_000 }));
    await exec({ timeoutSeconds: 600 });
    expect(box.exec).toHaveBeenLastCalledWith("npm ci", expect.objectContaining({ timeoutMs: 600_000 }));
    expect((await exec({ timeoutSeconds: 601 })).isError).toBe(true);
    expect(box.exec).toHaveBeenCalledTimes(2);

    // What the API answers when it stops a command: 408 PROCESS_TIMEOUT.
    box.exec.mockRejectedValue(new SandboxError("Process timed out", { status: 408, code: "PROCESS_TIMEOUT" }));
    const stopped = await exec({ timeoutSeconds: 60 });
    expect(stopped.isError).toBe(true);
    expect(stopped.text).toMatch(/stopped after 60 seconds.*larger timeoutSeconds \(at most 600\).*background: true/);
    expect((await exec({ timeoutSeconds: 600 })).text).not.toContain("larger timeoutSeconds");
    box.exec.mockRejectedValue(new SandboxError("Sandbox is gone", { status: 404, code: "NOT_FOUND" }));
    expect((await exec({})).text).toContain("Sandbox is gone");

    box.exec.mockClear();
    for (const [command, output] of [
      ["echo \"it's built\"; exit 3", "it's built\n\nexit code 3\n"],
      ["printf foo", "foo\nexit code 0\n"],
    ]) {
      const started = await exec({ command, background: true });
      expect(started.isError).toBe(false);
      const { log, next } = JSON.parse(started.text) as { log: string; next: string };
      expect(next).toContain(`tail -n 40 ${log}`);
      try {
        execFileSync("/bin/sh", ["-c", box.process.spawn.mock.lastCall![0] as string]);
        expect(readFileSync(log, "utf8")).toBe(output);
      } finally {
        rmSync(log, { force: true });
      }
    }
    expect(box.exec).not.toHaveBeenCalled();
  } finally {
    await client.close();
    await server.close();
  }
});
