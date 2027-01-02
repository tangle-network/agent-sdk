import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  interactionResponseCommandDigest,
  type AgentExactRunControlRef,
  type InteractionResponse,
} from "@tangle-network/agent-interface";
import { describe, expect, it } from "vitest";
import {
  CliBridgeListingError,
  cliBridgeControls,
  createCliBridgeProvider,
} from "@tangle-network/agent-provider-cli-bridge";
import { BRIDGE_START_MS, startActualBridge } from "./actual-bridge.js";

const actualBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;

const CLAUDE = "claude-code/requested-model";
const PI = "pi/tangle-router/sdk-integration-model";
// A local Bridge runs the runner with no jail, which is how a person's own machine serves Braid.
const LOCAL_BRIDGE = { BRIDGE_JAIL_MODE: "off" };

async function refusal(promise: Promise<unknown>): Promise<CliBridgeListingError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CliBridgeListingError) return error;
    throw error;
  }
  throw new Error("the Bridge answered a list it should have refused");
}

/** One session as Claude Code records it in its own store: a prompt and its answer. */
function claudeSession(file: string, id: string, cwd: string, day: number, prompt: string): void {
  const timestamp = new Date(Date.UTC(2026, 0, day)).toISOString();
  const records = [
    {
      type: "user", sessionId: id, cwd, uuid: `${id}-u1`, parentUuid: null, timestamp, isSidechain: false,
      userType: "external", entrypoint: "cli", version: "2.1.346",
      message: { role: "user", content: [{ type: "text", text: prompt }] },
    },
    {
      type: "assistant", sessionId: id, cwd, uuid: `${id}-a1`, parentUuid: `${id}-u1`, timestamp, isSidechain: false,
      userType: "external", version: "2.1.346",
      message: {
        id: `msg_${id}`, type: "message", role: "assistant", model: "claude-sonnet-5-5",
        content: [{ type: "text", text: "OK" }], stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 1 },
      },
    },
  ];
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, { mode: 0o600 });
  const at = new Date(Date.UTC(2026, 0, day));
  utimesSync(file, at, at);
}

actualBridge("the runner's own lists through a real Bridge", () => {
  // Before this, the capability document had no key for two facts a client draws from: whether the
  // runner lists its commands and whether it takes an image as an image. The Bridge under test
  // may not publish them yet, so the caller's `fetch` adds them to the real Bridge's own document,
  // as a Bridge that publishes them sends it. Everything else in the document is the Bridge's.
  it("reads from the Bridge's document whether the runner lists commands and takes images", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    try {
      const stating = (commands: boolean, image: boolean) =>
        (async (input, init) => {
          const response = await fetch(input, init);
          if (new URL(String(input)).pathname !== "/v1/capabilities" || !response.ok) return response;
          const document = await response.json() as { sessions: Record<string, boolean> };
          return Response.json({
            ...document,
            sessions: { ...document.sessions, commands },
            turnInput: { image },
          });
        }) as typeof fetch;

      const yes = await createCliBridgeProvider({
        baseUrl: bridge.baseUrl, defaultModel: CLAUDE, fetch: stating(true, true),
      }).capabilities();
      expect(yes.sessions, bridge.logs()).toMatchObject({ continue: true, commands: true });
      expect(yes.turnInput).toEqual({ image: true });
      expect(cliBridgeControls(yes)).toMatchObject({
        retainedSession: true, runnerCommands: true, nativeImageInput: true,
      });

      // A stated "no" stays a no: it is neither dropped nor read as unknown.
      const no = await createCliBridgeProvider({
        baseUrl: bridge.baseUrl, defaultModel: CLAUDE, fetch: stating(false, false),
      }).capabilities();
      expect(no.sessions.commands).toBe(false);
      expect(no.turnInput).toEqual({ image: false });
      expect(cliBridgeControls(no)).toMatchObject({ runnerCommands: false, nativeImageInput: false });

      // The Bridge's own document, untouched: the controls say exactly what it says, and nothing more.
      const own = await createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: CLAUDE }).capabilities();
      const controls = cliBridgeControls(own);
      expect(controls.runnerCommands).toBe(own.sessions.commands);
      expect(controls.nativeImageInput).toBe(own.turnInput?.image);
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 60_000);

  // Before this, a consumer could not show the runner's slash commands: the Bridge lists them
  // per session, and the provider had no way to ask.
  it("lists the commands a retained Claude Code session's runner offers", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    const gets: string[] = [];
    try {
      const provider = createCliBridgeProvider({
        baseUrl: bridge.baseUrl,
        defaultModel: CLAUDE,
        fetch: (async (input, init) => {
          if ((init?.method ?? "GET") === "GET") gets.push(new URL(String(input)).pathname);
          return fetch(input, init);
        }) as typeof fetch,
      });
      // Reading the capability document is what tells create that this route has a native session.
      await provider.capabilities();
      const environment = await provider.create({
        idempotencyKey: "sdk-runner-listings-commands-environment",
        profile: { name: "runner-listings-commands", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const sessionId = "sdk-runner-listings-commands-session";
      const reference = await environment.dispatch!({
        prompt: "evidence-case:retained continue",
        sessionId,
        turnId: "sdk-runner-listings-commands-turn",
        executionId: "sdk-runner-listings-commands-run",
        interactions: { permission: true },
      });
      const controlRef = reference.controlRef as AgentExactRunControlRef;
      const session = environment.session!(sessionId, { controlRef });
      expect((await session.result()).success, bridge.logs()).toBe(true);

      // The runner's own answer, as the Bridge reads it: where a command came from is its
      // `source`, and a name the runner keeps for itself is not listed.
      const commands = await provider.runnerCommands({ sessionId });
      expect(commands, bridge.logs()).toEqual([
        { name: "review-pr", description: "Review a pull request", argumentHint: "<number>", source: "user" },
        { name: "clear", description: "Start a new session", aliases: ["reset", "new"], source: "builtin" },
      ]);
      expect(gets).toContain(`/v1/sessions/${sessionId}/commands`);

      // A session the Bridge does not hold is a refusal with the Bridge's code, never an empty list.
      const unknown = await refusal(provider.runnerCommands({ sessionId: "sdk-runner-listings-never-created" }));
      expect({ code: unknown.code, status: unknown.status }).toEqual({ code: "not_found_error", status: 404 });

      // The caller's signal ends the read.
      const aborted = new AbortController();
      aborted.abort(new Error("caller gave up"));
      await expect(provider.runnerCommands({ sessionId, signal: aborted.signal })).rejects.toThrow("caller gave up");
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);

  it("answers an empty list for a runner that offers no commands", async () => {
    const bridge = await startActualBridge("pi");
    try {
      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: PI });
      const environment = await provider.create({
        idempotencyKey: "sdk-runner-listings-pi-environment",
        profile: { name: "runner-listings-pi", harness: "pi" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const sessionId = "sdk-runner-listings-pi-session";
      const reference = await environment.dispatch!({
        prompt: "prove the runner listing",
        sessionId,
        turnId: "sdk-runner-listings-pi-turn",
        executionId: "sdk-runner-listings-pi-run",
        interactions: { permission: true },
      });
      const controlRef = reference.controlRef as AgentExactRunControlRef;
      const session = environment.session!(sessionId, { controlRef });
      for await (const event of session.events({ since: "0" })) {
        if (event.normalized?.type !== "interaction") continue;
        const request = event.normalized.request;
        const binding = { ...request.binding, requestDigest: request.requestDigest };
        const response: InteractionResponse = { id: request.id, outcome: "accepted", data: { grant: ["allow_once"] } };
        await environment.respondToInteraction!({
          operationId: "sdk-runner-listings-pi-response",
          binding,
          response,
          commandDigest: interactionResponseCommandDigest({ binding, response }),
        });
      }

      // The Bridge asks the session's live runner, which has none.
      expect(await provider.runnerCommands({ sessionId }), bridge.logs()).toEqual([]);
      // Pi has no sessions of its own that the Bridge can continue, and an isolated Bridge
      // lists none for any runner: the refusal keeps the Bridge's code.
      const denied = await refusal(provider.nativeSessions({ cwd: bridge.projectDir }));
      expect({ code: denied.code, status: denied.status }).toEqual({ code: "capability_denied", status: 403 });
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);

  // Before this, a consumer that wanted to continue a session started in a terminal had to know
  // its id: nothing listed the runner's own sessions of a directory.
  it("lists the sessions the runner started itself in one working directory, newest first", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "agent-sdk-runner-listings-")));
    // The Bridge reads the runner's own store under its user's home, and only when it runs with that user's setup.
    const bridge = await startActualBridge("claude", { ...LOCAL_BRIDGE, BRIDGE_HOST_CONFIGURATION: "user", HOME: home });
    try {
      const work = realpathSync(bridge.projectDir);
      const other = join(home, "another-directory");
      mkdirSync(other, { recursive: true, mode: 0o700 });
      const older = "11111111-1111-4111-8111-111111111111";
      const newer = "22222222-2222-4222-8222-222222222222";
      const elsewhere = "33333333-3333-4333-8333-333333333333";
      const projects = join(home, ".claude", "projects");
      claudeSession(join(projects, "work", `${older}.jsonl`), older, work, 1, "the word is plum\nand a second line");
      claudeSession(join(projects, "work", `${newer}.jsonl`), newer, work, 2, "fix the flaky upload test");
      claudeSession(join(projects, "other", `${elsewhere}.jsonl`), elsewhere, other, 3, "another directory");

      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: CLAUDE });
      // The route comes from the provider's default model when the caller names none.
      expect(await provider.nativeSessions({ cwd: work }), bridge.logs()).toEqual([
        { id: newer, cwd: work, updatedAt: "2026-01-02T00:00:00.000Z", title: "fix the flaky upload test" },
        { id: older, cwd: work, updatedAt: "2026-01-01T00:00:00.000Z", title: "the word is plum" },
      ]);
      expect(await provider.nativeSessions({ cwd: work, model: CLAUDE, limit: 1 })).toEqual([
        { id: newer, cwd: work, updatedAt: "2026-01-02T00:00:00.000Z", title: "fix the flaky upload test" },
      ]);
      // A session of another directory is listed only for that directory.
      expect((await provider.nativeSessions({ cwd: other })).map((session) => session.id)).toEqual([elsewhere]);

      // The Bridge's refusals keep their code and status.
      const relative = await refusal(provider.nativeSessions({ cwd: "relative/path" }));
      expect({ code: relative.code, status: relative.status }).toEqual({ code: "invalid_request_error", status: 400 });
      const unserved = await refusal(provider.nativeSessions({ cwd: work, model: "no-such-runner/model" }));
      expect({ code: unserved.code, status: unserved.status }).toEqual({ code: "invalid_request_error", status: 400 });
      // A limit that is not a count never reaches the Bridge.
      await expect(provider.nativeSessions({ cwd: work, limit: 0 })).rejects.toThrow(/positive integer/u);
    } finally {
      await bridge.stop();
      rmSync(home, { recursive: true, force: true });
    }
  }, BRIDGE_START_MS + 45_000);
});
