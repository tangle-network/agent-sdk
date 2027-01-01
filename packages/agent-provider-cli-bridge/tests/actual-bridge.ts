import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const BRIDGE_ROOT = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim();

/**
 * How long a Bridge process may take to listen. A busy gate host needed more than 15 s. A test's own
 * limit is this, once for each start it makes, plus the time the test needs.
 */
export const BRIDGE_START_MS = 60_000;

/** A real child speaking the Pi JSONL RPC protocol through the actual bridge app. */
const fakePi = String.raw`#!/usr/bin/python3
import json
import os
import re
import sys
import traceback

args = sys.argv[1:]
trace_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fake-pi.trace")

def record(value):
    with open(trace_path, "a", encoding="utf-8") as trace:
        trace.write(json.dumps(value) + "\n")

record({"kind": "process", "pid": os.getpid(), "args": args})

def record_exception(kind, value, tb):
    with open(trace_path, "a", encoding="utf-8") as trace:
        trace.write("\n" + "".join(traceback.format_exception(kind, value, tb)))

sys.excepthook = record_exception

if len(args) >= 2 and args[0] == "auth" and args[1] == "print-api-key":
    print("sdk-cli-bridge-integration-token", flush=True)
    raise SystemExit(0)

if "--version" in args:
    print("pi integration fixture", flush=True)
    raise SystemExit(0)

# The Bridge's extension raises tool approval as a confirm dialog; the dialog's title is the extension's own.
# An installed MCP adapter package is also an --extension, and is a directory.
dialog_title = None
for index, value in enumerate(args[:-1]):
    if value == "--extension" and os.path.isfile(args[index + 1]):
        with open(args[index + 1], encoding="utf-8") as extension:
            dialog = re.search(r"""ctx\.ui\.confirm\(["']([^"']+)["']""", extension.read())
        dialog_title = dialog.group(1) if dialog else dialog_title
if dialog_title is None:
    raise RuntimeError("the actual Bridge did not load an extension that confirms tool use")
if "--mcp-config" in args:
    with open(args[args.index("--mcp-config") + 1], encoding="utf-8") as mcp_config:
        record({"kind": "mcp", "pid": os.getpid(), "servers": sorted(json.load(mcp_config).get("mcpServers", {}))})
session_id = args[args.index("--session" if "--session" in args else "--session-id") + 1]

def send(value):
    print(json.dumps(value), flush=True)

def respond(command, **fields):
    send({"id": command.get("id"), "type": "response", "command": command.get("type"), "success": True, **fields})

def update(kind, **fields):
    send({"type": "message_update", "assistantMessageEvent": {"type": kind, "contentIndex": 0, **fields}})

def settle(text, usage, stop_reason="stop"):
    """End the run the way Pi does: its last message, the turn, the agent, then no work left."""
    if text:
        update("text_delta", delta=text)
    message = {"role": "assistant", "content": [{"type": "text", "text": text}] if text else [], "usage": usage, "stopReason": stop_reason}
    send({"type": "message_end", "message": message})
    send({"type": "turn_end", "message": message, "toolResults": []})
    send({"type": "agent_end", "messages": [message], "willRetry": False})
    send({"type": "agent_settled", "aborted": stop_reason == "aborted"})

TOOL = {"toolCallId": "actual-tool", "toolName": "bash"}
TOOL_ARGS = {"command": "printf integration"}
DIALOG_ID = "native-permission"

def finish_tool(output, is_error):
    send({"type": "tool_execution_end", **TOOL, "result": {"content": [{"type": "text", "text": output}]}, "isError": is_error})

turns = 0
awaiting_permission = False
for line in sys.stdin:
    message = json.loads(line)
    kind = message.get("type")
    if kind == "prompt":
        turns += 1
        prompt_message = str(message.get("message") or "")
        record({"kind": "command", "pid": os.getpid(), "type": "prompt", "turn": turns, "message": prompt_message})
        if "fail-turn" in prompt_message:
            # A runner that refuses the turn: the Bridge ends the run failed and records this as its cause.
            respond(message, success=False, error="fixture runner refused the turn: upstream said no")
            continue
        respond(message)
        send({"type": "agent_start"})
        send({"type": "turn_start"})
        identity_marker = next((marker for marker in ("identity-a", "identity-b") if marker in prompt_message), None)
        if identity_marker is not None:
            settle(identity_marker, {"input": 3, "output": 1})
        elif turns == 1:
            update("thinking_delta", delta="native reasoning")
            update("toolcall_end", toolCall={"type": "toolCall", "id": TOOL["toolCallId"], "name": TOOL["toolName"], "arguments": TOOL_ARGS})
            send({"type": "tool_execution_start", **TOOL, "args": TOOL_ARGS})
            awaiting_permission = True
            send({"type": "extension_ui_request", "id": DIALOG_ID, "method": "confirm", "title": dialog_title,
                  "message": json.dumps({"toolName": TOOL["toolName"], "input": TOOL_ARGS})})
        else:
            settle("native continuation accepted", {"input": 5, "output": 4})
    elif kind == "extension_ui_response" and message.get("id") == DIALOG_ID and awaiting_permission:
        awaiting_permission = False
        # The extension lets the tool run only for a dialog answered with confirmed: true.
        allowed = message.get("confirmed") is True
        finish_tool("integration" if allowed else "permission denied", not allowed)
        settle("native response accepted" if allowed else "native response refused", {"input": 4, "output": 3})
    elif kind == "get_state":
        respond(message, data={"sessionId": session_id, "messageCount": turns * 2})
    elif kind == "get_commands":
        respond(message, data={"commands": []})
    elif kind == "abort":
        if awaiting_permission:
            awaiting_permission = False
            finish_tool("permission denied", True)
            settle("", {"input": 4, "output": 0}, "aborted")
        respond(message)
    elif message.get("id") is not None and kind != "extension_ui_response":
        respond(message, success=False, error="Unknown command: " + str(kind))
`;

interface FakePiTraceEntry {
  readonly kind?: string;
  readonly pid?: number;
  readonly args?: string[];
  /** MCP server names in the `--mcp-config` the Bridge started this process with. */
  readonly servers?: string[];
  readonly type?: string;
  readonly turn?: number;
  readonly message?: string;
}

interface RunningBridge {
  readonly baseUrl: string;
  readonly projectDir: string;
  readonly logs: () => string;
  readonly readPiTrace: () => FakePiTraceEntry[];
  readonly restart: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export async function startActualBridge(
  harness: "pi" | "claude" | "opencode" = "pi",
  bridgeEnv: Readonly<Record<string, string>> = {},
  // What the Claude Code stand-in answers to `--version`. The Bridge offers some capabilities only
  // for a version it has proven (history import for one), so a case that needs one names it here.
  standIn: { readonly claudeVersion?: string } = {},
): Promise<RunningBridge> {
  if (!BRIDGE_ROOT) {
    throw new Error("CLI_BRIDGE_INTEGRATION_ROOT must name an installed cli-bridge source checkout");
  }
  const bridgeTsx = join(BRIDGE_ROOT, "node_modules", ".bin", "tsx");
  const fixtureRoot = mkdtempSync(join(homedir(), ".cache", "agent-sdk-cli-bridge-"));
  const dataDir = join(fixtureRoot, "data");
  const agentDir = join(fixtureRoot, "pi-agent");
  const projectDir = join(fixtureRoot, "project");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  mkdirSync(projectDir, { recursive: true, mode: 0o700 });
  // The Bridge mounts MCP servers for Pi only when the pi-mcp-adapter package is installed in
  // the agent directory; the fake Pi records the `--mcp-config` it receives instead of loading it.
  const piMcpAdapterDir = join(agentDir, "npm", "node_modules", "pi-mcp-adapter");
  mkdirSync(piMcpAdapterDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(piMcpAdapterDir, "package.json"), JSON.stringify({ name: "pi-mcp-adapter", version: "0.0.0" }), { mode: 0o600 });
  const fakePiPath = join(projectDir, "fake-pi");
  const fakeClaudePath = join(projectDir, "fake-claude");
  const claudeFixture = readFileSync(new URL("./fixtures/claude-evidence.py", import.meta.url), "utf8");
  const claudeVersionLine = 'print("claude evidence fixture")';
  if (!claudeFixture.includes(claudeVersionLine)) throw new Error("the Claude Code stand-in no longer prints its version where this harness replaces it");
  writeFileSync(
    fakeClaudePath,
    standIn.claudeVersion === undefined
      ? claudeFixture
      : claudeFixture.replace(claudeVersionLine, `print(${JSON.stringify(standIn.claudeVersion)})`),
    { mode: 0o700 },
  );
  const fakeOpencodePath = join(projectDir, "fake-opencode");
  writeFileSync(fakeOpencodePath, readFileSync(new URL("./fixtures/opencode-evidence.py", import.meta.url)), { mode: 0o700 });
  const fakePiTracePath = join(projectDir, "fake-pi.trace");
  writeFileSync(fakePiPath, fakePi, { encoding: "utf8", mode: 0o700 });
  chmodSync(fakePiPath, 0o700);
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "tangle-router": {
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:9/v1",
          models: [{ id: "sdk-integration-model", api: "openai-completions" }],
        },
      },
    }),
    { encoding: "utf8", mode: 0o600 },
  );
  const port = await freePort();
  const spawnBridge = (): ReturnType<typeof spawn> => spawn(bridgeTsx, ["src/server.ts"], {
    cwd: BRIDGE_ROOT,
    env: {
      ...process.env,
      BRIDGE_HOST: "127.0.0.1",
      BRIDGE_PORT: String(port),
      BRIDGE_BACKENDS: harness,
      CLAUDE_BIN: fakeClaudePath,
      OPENCODE_BIN: fakeOpencodePath,
      BRIDGE_DATA_DIR: dataDir,
      BRIDGE_JAIL_MODE: "fs-jail",
      BRIDGE_TRACE: "off",
      // No case here waits for the runner's timeout. A stand-in that writes a ring's worth of events
      // (1,100 messages) took 5.4 s on a quiet gate host and 30.3 s on one under CPU pressure, so a
      // short limit decided those cases by host load. Each test's own limit still bounds a hang.
      CLI_TIMEOUT_MS: "100000",
      PI_TIMEOUT_MS: "10000",
      PI_BIN: fakePiPath,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: join(agentDir, "sessions"),
      ...bridgeEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let child = spawnBridge();
  let output = "";
  const append = (chunk: Buffer): void => {
    output = `${output}${chunk.toString()}`.slice(-30_000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  let stopped = false;
  const restart = async (): Promise<void> => {
    if (stopped) throw new Error("cannot restart a stopped actual Bridge fixture");
    await stopChild(child);
    child = spawnBridge();
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    await waitForBridge(child, `http://127.0.0.1:${port}`, () => output);
  };
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await stopChild(child);
    rmSync(fixtureRoot, { recursive: true, force: true });
    if (existsSync(fixtureRoot)) {
      throw new Error("actual Bridge fixture cleanup left its temporary root");
    }
  };
  try {
    await waitForBridge(child, `http://127.0.0.1:${port}`, () => output);
  } catch (error) {
    await stop();
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nActual Bridge output:\n${output}`,
    );
  }
  const logs = (): string => {
    const trace = existsSync(fakePiTracePath)
      ? readFileSync(fakePiTracePath, "utf8")
      : "<fake Pi did not start>";
    return `${output}\nFake Pi trace:\n${trace}`;
  };
  const readPiTrace = (): FakePiTraceEntry[] => {
    if (!existsSync(fakePiTracePath)) return [];
    return readFileSync(fakePiTracePath, "utf8")
      .split(/\r?\n/u)
      .flatMap((line): FakePiTraceEntry[] => {
        if (!line.trim()) return [];
        try {
          const value = JSON.parse(line) as unknown;
          return value && typeof value === "object"
            ? [value as FakePiTraceEntry]
            : [];
        } catch {
          return [];
        }
      });
  };
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    projectDir,
    logs,
    readPiTrace,
    restart,
    stop,
  };
}

async function waitForBridge(
  child: ReturnType<typeof spawn>,
  baseUrl: string,
  logs: () => string,
): Promise<void> {
  const deadline = Date.now() + BRIDGE_START_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`actual Bridge exited during startup with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(`${baseUrl}/`);
      if (response.ok) return;
    } catch {
      // The listener is not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`actual Bridge did not listen within ${BRIDGE_START_MS}ms\n${logs()}`);
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    child.once("exit", finish);
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish();
    }, 5_000);
    timer.unref();
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("could not determine the actual Bridge integration port");
  }
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
