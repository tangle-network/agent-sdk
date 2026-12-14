/**
 * The Bridge's terminal sessions through the provider: a real Bridge server, a real
 * pseudo-terminal and a real executable in it. The executable is a disposable terminal program
 * that calls no model: it draws a line, echoes each line typed into it and reports its size.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  agentInteractiveSessionControlClaimRequestDigest,
  agentInteractiveSessionPromptRequestDigest,
  agentInteractiveSessionRunRef,
  agentInteractiveSessionStopRequestDigest,
  canonicalAgentProfileDigest,
  type AgentInteractiveSession,
  type AgentInteractiveSessionControlClaim,
  type AgentInteractiveSessionRef,
  type AgentInteractiveSessionStart,
  type AgentInteractiveTerminalSession,
  type TerminalOutputEvent,
} from "@tangle-network/agent-interface";
import type {
  AgentEnvironment,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import { runInteractiveSessionConformance } from "@tangle-network/agent-provider-testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cliBridgeControls,
  createCliBridgeProvider,
} from "@tangle-network/agent-provider-cli-bridge";
import { startActualBridge } from "./actual-bridge.js";

const terminalBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;

const MODEL = "claude-code/requested-model";
const NINE_FLAGS = {
  start: true,
  control: true,
  status: true,
  attach: true,
  reattach: true,
  sendPrompt: true,
  input: true,
  resize: true,
  stop: true,
};

/**
 * The runner. Started in a terminal it records the start and becomes the terminal program;
 * started any other way (the Bridge's structured route, a version or login probe) it hands the
 * call to the evidence fixture the other tests of this package use as Claude Code.
 */
const terminalProgram = String.raw`#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), child = require("node:child_process");
const args = process.argv.slice(2);
const here = path.dirname(process.argv[1]);
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  const run = child.spawnSync(path.join(here, "structured-claude"), args, { stdio: "inherit" });
  process.exit(run.status === null ? 1 : run.status);
}
fs.appendFileSync(path.join(here, "terminal-starts.log"), JSON.stringify({ pid: process.pid, args }) + "\n");
const say = (text) => process.stdout.write(text + "\r\n");
say("fixture ready " + process.stdout.columns + "x" + process.stdout.rows);
process.stdout.on("resize", () => say("size " + process.stdout.columns + "x" + process.stdout.rows));
process.stdin.setRawMode(true);
let line = "";
process.stdin.on("data", (chunk) => {
  const text = chunk.toString("utf8").replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "");
  for (const char of text) {
    if (char !== "\r") { line += char; continue; }
    const done = line;
    line = "";
    if (done === "quit") process.exit(0);
    say("echo: " + done);
  }
});
`;

function claimRequest(
  ref: AgentInteractiveSessionRef,
  operationId: string,
  holderId: string,
  expectedGeneration: number,
) {
  const material = { operationId, ref, holderId, expectedGeneration };
  return { ...material, requestDigest: agentInteractiveSessionControlClaimRequestDigest(material) };
}

function promptCommand(
  ref: AgentInteractiveSessionRef,
  control: AgentInteractiveSessionControlClaim,
  operationId: string,
  prompt: string,
) {
  const material = { operationId, ref, control, prompt };
  return { ...material, requestDigest: agentInteractiveSessionPromptRequestDigest(material) };
}

function stopCommand(
  ref: AgentInteractiveSessionRef,
  control: AgentInteractiveSessionControlClaim,
  operationId: string,
) {
  const material = { operationId, ref, control };
  return { ...material, requestDigest: agentInteractiveSessionStopRequestDigest(material) };
}

/** Read one terminal stream into memory until it ends, as a client would. */
function read(
  terminal: AgentInteractiveTerminalSession,
  options: { since?: number; signal?: AbortSignal } = {},
) {
  const events: TerminalOutputEvent[] = [];
  const state: { ended: boolean; failure?: unknown } = { ended: false };
  const text = (): string =>
    events.flatMap((event) => (event.type === "output" ? [event.data] : [])).join("");
  const finished = (async () => {
    try {
      for await (const event of terminal.events(options)) events.push(event);
    } catch (error) {
      state.failure = error;
    } finally {
      state.ended = true;
    }
  })();
  const until = async (seen: () => boolean, label: string): Promise<void> => {
    const deadline = Date.now() + 15_000;
    while (!seen()) {
      if (state.ended || Date.now() > deadline) {
        throw new Error(
          `${label} was not seen (ended=${state.ended}, failure=${String(state.failure)}): ${JSON.stringify(text())}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  return { events, state, text, finished, until };
}

terminalBridge("the Bridge's terminal sessions as interactiveAgent", () => {
  let bridge: Awaited<ReturnType<typeof startActualBridge>>;
  let fixtureDir: string;
  let options: Parameters<typeof createCliBridgeProvider>[0];
  let environment: AgentEnvironment;
  /** Sessions the Bridge holds. It records one when it starts a runner, before the answer. */
  const bridgeSessions = async (): Promise<number> => {
    const listing = await (await fetch(`${bridge.baseUrl}/v1/interactive`)).json() as {
      data: { sessions: unknown[] };
    };
    return listing.data.sessions.length;
  };
  /** Runner processes that really started: each writes one line when it comes up. */
  const processCount = (): number => {
    const log = join(fixtureDir, "terminal-starts.log");
    return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
  };
  /**
   * The line lands a moment after the Bridge answered the start (later on a loaded host), so the
   * count is awaited, then held for a moment to catch a second process.
   */
  const processesStarted = async (expected: number): Promise<void> => {
    const deadline = Date.now() + 15_000;
    while (processCount() < expected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(processCount()).toBe(expected);
  };
  const createInput = (key: string): CreateAgentEnvironmentInput => ({
    idempotencyKey: key,
    profile: { name: "terminal-session", harness: "claude-code" },
    workspace: { cwd: { base: "host", path: bridge.projectDir } },
  });
  const startRequest = (
    target: AgentEnvironment,
    name: string,
    extra: Partial<AgentInteractiveSessionStart> = {},
  ): AgentInteractiveSessionStart => {
    const profile = { name: "terminal-session", harness: "claude-code" as const };
    const input = {
      profile,
      requestedProfileDigest: canonicalAgentProfileDigest(profile),
      cwd: bridge.projectDir,
      cols: 100,
      rows: 30,
      ...extra,
    };
    return {
      run: agentInteractiveSessionRunRef(
        {
          provider: target.provider,
          environmentId: target.id,
          sessionId: `sdk-terminal-${name}`,
          executionId: `sdk-terminal-${name}-execution`,
        },
        input,
      ),
      ...input,
    };
  };
  /** The Bridge's launch claim is generation 1; a coordinator takes generation 2. */
  const takeControl = async (
    session: AgentInteractiveSession,
    name: string,
  ): Promise<AgentInteractiveSessionControlClaim> => {
    const claim = await session.claimControl(
      claimRequest(session.ref, `${name}-claim`, `${name}-coordinator`, 1),
    );
    if (claim.status !== "accepted" || claim.control === undefined) {
      throw new Error(`control claim was ${claim.status}`);
    }
    return claim.control;
  };

  beforeAll(async () => {
    mkdirSync(join(homedir(), ".cache"), { recursive: true });
    fixtureDir = mkdtempSync(join(homedir(), ".cache", "agent-sdk-cli-bridge-terminal-"));
    writeFileSync(
      join(fixtureDir, "structured-claude"),
      readFileSync(new URL("./fixtures/claude-evidence.py", import.meta.url)),
      { mode: 0o700 },
    );
    const program = join(fixtureDir, "terminal-claude.cjs");
    writeFileSync(program, terminalProgram, { encoding: "utf8", mode: 0o700 });
    const configDir = join(fixtureDir, "claude-config");
    mkdirSync(configDir, { mode: 0o700 });
    bridge = await startActualBridge("claude", {
      BRIDGE_JAIL_MODE: "off",
      CLAUDE_BIN: program,
      CLAUDE_CONFIG_DIR: configDir,
    });
    options = { baseUrl: bridge.baseUrl, defaultModel: MODEL, interactiveAgent: true };
    const provider = createCliBridgeProvider(options);
    // The route's document and the terminal document are read together.
    expect(cliBridgeControls(await provider.capabilities()).terminal).toEqual(NINE_FLAGS);
    environment = await provider.create(createInput("sdk-terminal-environment"));
  }, 60_000);

  afterAll(async () => {
    await bridge?.stop();
    if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("offers no terminal unless the caller asks for it", async () => {
    const { interactiveAgent: _asked, ...plain } = options;
    const provider = createCliBridgeProvider(plain);
    expect(cliBridgeControls(await provider.capabilities()).terminal).toBeUndefined();
    const withoutTerminal = await provider.create(createInput("sdk-terminal-not-asked"));
    expect(withoutTerminal.startInteractive).toBeUndefined();
    expect(withoutTerminal.interactive).toBeUndefined();
    expect(environment.capabilities?.interactiveAgent).toEqual(NINE_FLAGS);
  });

  it("meets the testkit's interactive session conformance on a real pseudo-terminal", async () => {
    const ran = processCount();
    const request = startRequest(environment, "conformance");
    const report = await runInteractiveSessionConformance({
      name: "cli-bridge-terminal",
      request,
      changedRequest: { ...request, initialPrompt: "Run a different task." },
      start: (value) => environment.startInteractive!(value),
      interactive: (ref) => environment.interactive!(ref),
      startCount: bridgeSessions,
      initialControlGeneration: 1,
    });
    expect(report.checked).toEqual([
      "start-admission",
      "start-replay-running",
      "changed-start-conflict",
      "launch-generation-fence",
      "control-claim-accepted",
      "claim-replay-after-lost-response",
      "stale-takeover-rejection",
      "claim-operation-conflict",
      "prompt-replay-after-lost-response",
      "prompt-operation-conflict",
      "stale-incarnation-prompt-rejection",
      "terminal-mutations-with-current-control",
      "stale-terminal-mutation-rejection",
      "stale-terminal-socket-close",
      "stale-attach-rejection",
      "stale-stop-rejection",
      "stop-accepted",
      "start-replay-exited",
    ]);
    // One runner process for the whole suite: every replay reached the same one.
    await processesStarted(ran + 1);
  }, 60_000);

  it("carries terminal bytes both ways, survives a detach and reattaches from a rebuilt provider", async () => {
    const ran = processCount();
    const before = await bridgeSessions();
    const ref = await environment.startInteractive!(startRequest(environment, "io"));
    const session = environment.interactive!(ref);
    expect(await session.status()).toMatchObject({ state: "running" });
    const control = await takeControl(session, "io");

    const terminal = await session.attach({ control });
    expect(terminal.ref).toMatchObject({
      terminalSessionId: ref.run.sessionId,
      parentExecutionId: ref.run.executionId,
      cols: 100,
      rows: 30,
      isRunning: true,
    });
    const first = read(terminal);
    await first.until(() => first.text().includes("fixture ready 100x30"), "the runner's first line");
    expect(first.events[0]).toMatchObject({ type: "ready", cols: 100, rows: 30 });

    await terminal.input({ data: "typed by the client\r" });
    await first.until(() => first.text().includes("echo: typed by the client"), "the echo of typed input");

    await terminal.resize({ cols: 90, rows: 28 });
    await first.until(() => first.text().includes("size 90x28"), "the runner's new size");
    expect(first.events).toContainEqual({ type: "resize", cols: 90, rows: 28 });
    expect(terminal.ref).toMatchObject({ cols: 90, rows: 28 });

    const prompt = promptCommand(ref, control, "io-prompt", "sent through the prompt route");
    expect(await session.sendPrompt!(prompt)).toMatchObject({ status: "accepted" });
    await first.until(
      () => first.text().includes("echo: sent through the prompt route"),
      "the echo of the prompt",
    );
    // A retry of the same operation is answered and types nothing a second time.
    expect(await session.sendPrompt!(prompt)).toMatchObject({ status: "replayed" });

    const lastSeq = Math.max(
      ...first.events.flatMap((event) => (event.type === "output" ? [event.seq] : [])),
    );
    expect(terminal.cursors.latest).toBe(lastSeq);

    // Detach ends this client's reading and nothing else.
    expect(await terminal.detach()).toMatchObject({ status: "detached" });
    await first.finished;
    expect(first.state.failure).toBeUndefined();
    await expect(terminal.input({ data: "after detach\r" })).rejects.toMatchObject({
      code: "unknown_connection",
    });
    expect(await session.status()).toMatchObject({ state: "running" });

    // A client that restarted holds only the environment id, the reference and its claim.
    const rebuilt = await createCliBridgeProvider(options).get!(environment.id);
    const again = rebuilt!.interactive!(ref);
    const reattached = await again.attach({ control });
    const second = read(reattached, { since: lastSeq + 1 });
    await second.until(() => second.events.some((event) => event.type === "ready"), "the reattached stream");
    await reattached.input({ data: "typed after reattach\r" });
    await second.until(
      () => second.text().includes("echo: typed after reattach"),
      "the echo after reattach",
    );
    // Reading from a cursor replays nothing the first client already holds.
    expect(second.text()).not.toContain("typed by the client");
    for (const event of second.events) {
      if (event.type === "output") expect(event.seq).toBeGreaterThan(lastSeq);
    }

    // Stop ends the runner: the open stream reads its exit and then ends.
    expect(await again.stop(stopCommand(ref, control, "io-stop"))).toMatchObject({
      status: "accepted",
      effect: "stopped",
    });
    await second.finished;
    expect(second.state.failure).toBeUndefined();
    expect(second.events.at(-1)).toMatchObject({ type: "exit" });
    expect(reattached.ref.isRunning).toBe(false);
    expect(await again.status()).toMatchObject({ state: "exited", reason: "stopped" });
    expect(await bridgeSessions()).toBe(before + 1);
    await processesStarted(ran + 1);
  }, 60_000);

  it("ends this client's reading on destroy and leaves the runner to the Bridge", async () => {
    const ran = processCount();
    const provider = createCliBridgeProvider(options);
    const disposable = await provider.create(createInput("sdk-terminal-disposable"));
    const request = startRequest(disposable, "destroy");
    const ref = await disposable.startInteractive!(request);
    const control = await takeControl(disposable.interactive!(ref), "destroy");
    const terminal = await disposable.interactive!(ref).attach({ control });
    const reading = read(terminal);
    await reading.until(() => reading.text().includes("fixture ready"), "the runner's first line");

    // An open terminal stream must not hold the environment's transport open.
    await disposable.destroy!();
    await reading.finished;
    expect(reading.state.failure).toBeUndefined();
    expect(reading.events.some((event) => event.type === "exit")).toBe(false);
    await expect(disposable.startInteractive!(request)).rejects.toThrow(/destroyed/u);

    // The runner is the Bridge's: it is still running, and only an exact stop ends it.
    const rebuilt = await createCliBridgeProvider(options).get!(disposable.id);
    const session = rebuilt!.interactive!(ref);
    expect(await session.status()).toMatchObject({ state: "running" });
    expect(await session.stop(stopCommand(ref, control, "destroy-stop"))).toMatchObject({
      status: "accepted",
      effect: "stopped",
    });
    expect(await session.status()).toMatchObject({ state: "exited", reason: "stopped" });
    await processesStarted(ran + 1);

    // Sessions live in the Bridge's memory, so a restarted Bridge knows none of them.
    await bridge.restart();
    expect(await session.status()).toMatchObject({ state: "unknown", retryable: false });
  }, 60_000);
});
