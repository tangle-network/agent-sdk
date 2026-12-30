import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SandboxError, type Sandbox } from "sandbox-mcp-sdk";
import { z } from "zod";

const manifest = createRequire(import.meta.url)("../package.json") as { name: string; version: string };
const source = "@tangle-network/sandbox-mcp";
const maxSpendUsd = z.number().positive().describe("Lifetime USD ceiling for this sandbox's compute and Tangle Router calls.");
const sandboxId = z.string().min(1);
const reference = { sandboxId, maxSpendUsd };
const filePath = z.string().min(1).describe("File path inside the sandbox");

function result(value: unknown, isError = false) {
  return { isError, content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] };
}

export function createSandboxMcpServer(client: Pick<Sandbox, "create" | "get">) {
  const server = new McpServer({ name: manifest.name, version: manifest.version });

  async function getOwned(id: string) {
    const box = await client.get(id);
    if (box && box.metadata?.createdBy !== source) {
      throw new Error("This sandbox was created outside this MCP server.");
    }
    return box;
  }

  async function capped(id: string, ceiling: number) {
    const box = await getOwned(id);
    if (!box) throw new Error("Sandbox was deleted or does not exist.");
    const cap = await box.getSpendCap();
    if (cap.maxSpendUsd == null || cap.maxSpendUsd > ceiling) {
      throw new Error("Sandbox lifetime cap exceeds the authorized amount or is unset.");
    }
    return box;
  }

  server.registerTool("sandbox_create", {
    title: "Create a capped sandbox",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Create one isolated sandbox. Retry the same request with the same requestId.",
    inputSchema: {
      requestId: z.string().uuid(),
      maxSpendUsd,
      agent: z.enum(["claude-code", "codex", "opencode", "pi"]).optional(),
    },
  }, async ({ requestId, maxSpendUsd, agent }) => {
    const box = await client.create({
      idempotencyKey: requestId,
      maxSpendUsd,
      ownerContext: "isolated",
      secrets: [],
      metadata: { createdBy: source },
      ...(agent ? { backend: { type: agent } } : { agent: false }),
    }).catch((error: unknown) => {
      if (error instanceof SandboxError && error.allocationId) {
        throw new Error(`Create was interrupted for sandbox ${error.allocationId}. Retry request ${requestId} or delete that sandbox.`);
      }
      throw error;
    });
    const cap = await box.getSpendCap().catch(() => undefined);
    if (cap?.maxSpendUsd !== maxSpendUsd) {
      return result({ sandboxId: box.id, error: "Lifetime cap unconfirmed. Delete the sandbox before proceeding." }, true);
    }
    return result({ sandboxId: box.id, maxSpendUsd: cap.maxSpendUsd });
  });

  server.registerTool("sandbox_exec", {
    title: "Run a shell command",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description: "Execute a shell command inside the capped sandbox.", inputSchema: { ...reference, command: z.string().min(1) },
  }, async ({ sandboxId, maxSpendUsd, command }) => {
    const execution = await (await capped(sandboxId, maxSpendUsd)).exec(command);
    return result(execution, execution.exitCode !== 0);
  });
  server.registerTool("sandbox_write", {
    title: "Write a file",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: "Write a UTF-8 text file inside the sandbox.", inputSchema: { ...reference, path: filePath, content: z.string() },
  }, async ({ sandboxId, maxSpendUsd, path, content }) =>
    result(await (await capped(sandboxId, maxSpendUsd)).write(path, content)));
  server.registerTool("sandbox_read", {
    title: "Read a file",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "Read a UTF-8 text file inside the sandbox.", inputSchema: { ...reference, path: filePath },
  }, async ({ sandboxId, maxSpendUsd, path }) =>
    result(await (await capped(sandboxId, maxSpendUsd)).read(path)));
  server.registerTool("sandbox_run_agent", {
    title: "Run the coding agent",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description: "Run the coding agent selected at sandbox creation.", inputSchema: { ...reference, prompt: z.string().min(1) },
  }, async ({ sandboxId, maxSpendUsd, prompt }) => {
    const run = await (await capped(sandboxId, maxSpendUsd)).prompt(prompt);
    return result({ status: run.status, response: run.response, error: run.error, executionId: run.executionId }, !run.success);
  });
  server.registerTool("sandbox_delete", {
    title: "Delete a sandbox",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: "Permanently delete the sandbox, including when its budget is exhausted.", inputSchema: reference,
  }, async ({ sandboxId }) => {
    const box = await getOwned(sandboxId);
    return result(box ? await box.delete() : { sandboxId, outcome: "already_absent" });
  });
  return server;
}
