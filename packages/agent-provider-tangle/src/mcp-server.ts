import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SandboxError, type Sandbox } from "sandbox-mcp-sdk";
import { z } from "zod";

const manifest = createRequire(import.meta.url)("../package.json") as { name: string; version: string };
const source = "@tangle-network/sandbox-mcp";
const maxSpendUsd = z.number().positive().describe("Lifetime USD ceiling for this sandbox's compute and Tangle Router calls.");
const sandboxId = z.string().min(1);
const reference = { sandboxId, maxSpendUsd };
/** An install or a test run often needs minutes. The API's own default is 30 seconds. */
const defaultCommandSeconds = 300;
/** The longest a command may be waited for: https://docs.tangle.tools/sandbox/limits#commands-and-code */
const maxCommandSeconds = 600;
/** What the platform gives a sandbox like this one by itself. Set here so that the tool can say it. */
const defaultIdleMinutes = 5;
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
    description: `Create one isolated sandbox. Retry the same request with the same requestId. It bills while it runs. It stops after idleMinutes without work: ${defaultIdleMinutes} unless you set it. A running command counts as work, so it keeps the sandbox running and billing, up to maxSpendUsd. A stopped sandbox bills nothing for compute or storage, but this server cannot start it again: fetch your results before, and delete it when you are done.`,
    inputSchema: {
      requestId: z.string().uuid(),
      maxSpendUsd,
      agent: z.enum(["claude-code", "codex", "opencode", "pi"]).optional(),
      idleMinutes: z.number().int().positive().default(defaultIdleMinutes)
        .describe("Minutes without work until the sandbox stops. Allow for the time you or your user need between two calls."),
    },
  }, async ({ requestId, maxSpendUsd, agent, idleMinutes }) => {
    const box = await client.create({
      idempotencyKey: requestId,
      maxSpendUsd,
      idleTimeoutSeconds: idleMinutes * 60,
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
    description: `Run a shell command inside the capped sandbox and wait for its output. The command is stopped after timeoutSeconds: ${defaultCommandSeconds} unless you set it, ${maxCommandSeconds} at most. For a longer build or test run, or a server, set background: the answer comes at once and names a log file to look at later.`,
    inputSchema: {
      ...reference,
      command: z.string().min(1),
      timeoutSeconds: z.number().int().min(1).max(maxCommandSeconds).default(defaultCommandSeconds)
        .describe("Seconds until the command is stopped. Has no effect with background."),
      background: z.boolean().default(false)
        .describe("Start the command without waiting and without a time limit. Do not end the command with &: it would be stopped at once. Until it ends, the sandbox does not stop for being idle and keeps billing, up to its cap. A server never ends by itself: delete the sandbox when you are done."),
    },
  }, async ({ sandboxId, maxSpendUsd, command, timeoutSeconds, background }, { signal }) => {
    const box = await capped(sandboxId, maxSpendUsd);
    if (background) {
      const log = `/tmp/command-${randomUUID()}.log`;
      const quoted = `'${command.replaceAll("'", `'\\''`)}'`;
      const { pid } = await box.process.spawn(`sh -c ${quoted} > ${log} 2>&1; printf '\\nexit code %s\\n' "$?" >> ${log}`);
      return result({ pid, log, next: `Look at it with sandbox_exec: tail -n 40 ${log}. Its last line is "exit code N" once the command has ended by itself.` });
    }
    try {
      // A client that stops waiting also stops the command, so nothing keeps running unseen.
      const execution = await box.exec(command, { timeoutMs: timeoutSeconds * 1000, signal });
      return result(execution, execution.exitCode !== 0);
    } catch (error) {
      if (!(error instanceof SandboxError) || error.code !== "PROCESS_TIMEOUT") throw error;
      const longer = timeoutSeconds < maxCommandSeconds ? `a larger timeoutSeconds (at most ${maxCommandSeconds}), or with ` : "";
      return result(`The command was stopped after ${timeoutSeconds} seconds and its output was not kept. Files it already wrote are still there. Run it again with ${longer}background: true and look at its log later.`, true);
    }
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
