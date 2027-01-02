import type { AgentExactRunControlRef } from "@tangle-network/agent-interface";
import type { AgentTurnResult, CreateAgentEnvironmentInput } from "@tangle-network/agent-interface/environment-provider";
import { runSessionReplayConformance } from "@tangle-network/agent-provider-testkit";
import { describe, expect, it } from "vitest";
import {
  closeExactCliBridgeSession,
  createCliBridgeProvider,
} from "@tangle-network/agent-provider-cli-bridge";
import { BRIDGE_START_MS, startActualBridge } from "./actual-bridge.js";

const actualBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;

const MODEL = "claude-code/requested-model";
const LOCAL_BRIDGE = { BRIDGE_JAIL_MODE: "off" };

// A new HTTP reader gets a fresh chat completion envelope. The result,
// normalized messages, usage and event cursors must still be identical.
const replayResult = (result: AgentTurnResult) => ({
  ...result,
  events: result.events?.map(({ providerEvent: _envelope, ...event }) => event),
});

actualBridge("testkit conformance on a Claude Code native session", () => {
  it("releases the sole executor slot between independent graph workers on explicit teardown", async () => {
    const bridge = await startActualBridge("claude", {
      ...LOCAL_BRIDGE,
      BRIDGE_HOST_MAX_CONCURRENCY: "1",
      BRIDGE_HOST_ACQUIRE_DEADLINE_MS: "2000",
    });
    const closed: string[] = [];
    try {
      const options = {
        baseUrl: bridge.baseUrl,
        defaultModel: MODEL,
        closeNativeSessionsOnDestroy: true,
        fetch: (async (input, init) => {
          const path = new URL(String(input)).pathname;
          if (init?.method === "POST" && path.endsWith("/close")) closed.push(path);
          return fetch(input, init);
        }) as typeof fetch,
      };
      const provider = createCliBridgeProvider(options);
      // Before capability discovery Claude uses one-shot execution. The
      // remaining workers use real retained sessions, one slot between them.
      for (const role of ["one-shot", "source", "item", "join"]) {
        if (role === "source") await provider.capabilities();
        const sessionId = `graph-${role}`;
        const environment = await provider.create({
          name: sessionId,
          idempotencyKey: sessionId,
          profile: { name: role, harness: "claude-code" },
          workspace: { cwd: { base: "host", path: bridge.projectDir } },
        });
        const reference = await environment.dispatch!({
          sessionId,
          prompt: `evidence-case:${role}`,
          turnId: `${sessionId}-turn`,
          executionId: `${sessionId}-run`,
        });
        const controlRef = reference.controlRef!;
        const result = await environment.session!(sessionId, { controlRef }).result();
        expect(result.success, bridge.logs()).toBe(true);
        // Reading a finished run through a second handle never transfers its runner.
        const observer = await provider.get(environment.id);
        const reread = await observer!.session!(sessionId, { controlRef }).result();
        expect(replayResult(reread)).toEqual(replayResult(result));
        await observer!.destroy!();
        const endpoint = `/v1/sessions/${sessionId}/close`;
        expect(closed).not.toContain(endpoint);
        await Promise.all([environment.destroy!(), environment.destroy!()]);
        expect(closed.filter((path) => path === endpoint)).toHaveLength(role === "one-shot" ? 0 : 1);
      }
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);

  it("resumes a graph node's session from the new environment of its next visit", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    try {
      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: MODEL });
      await provider.capabilities();
      const sessionId = "graph-resumed-node";
      for (const visit of ["draft", "revise"]) {
        // Agent Runtime gives each visit an environment of its own and labels it with its key.
        const environment = await provider.create({
          idempotencyKey: `runtime:${visit}`,
          metadata: { retainedIdempotencyKey: `runtime:${visit}` },
          profile: { name: "writer", harness: "claude-code" },
          workspace: { cwd: { base: "host", path: bridge.projectDir } },
        });
        const { controlRef } = await environment.dispatch!({
          sessionId,
          prompt: `evidence-case:${visit}`,
          turnId: `${visit}-turn`,
          executionId: `${visit}-run`,
        });
        const result = await environment.session!(sessionId, { controlRef: controlRef! }).result();
        expect(result.success, bridge.logs()).toBe(true);
        expect(result.sessionId).toBe(sessionId);
        await environment.destroy!();
      }
    } finally {
      await bridge.stop();
    }
  }, 45_000);

  // The suite is the testkit's own: a detached turn keeps one durable control reference, a
  // competing run cannot read it, every event has a stable id, and both the same client and a
  // provider rebuilt from nothing replay the same events after a cursor.
  it("meets session replay conformance with the turn in the retained session", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    const posts: string[] = [];
    try {
      const options = {
        baseUrl: bridge.baseUrl,
        defaultModel: MODEL,
        fetch: (async (input, init) => {
          if (init?.method === "POST") posts.push(new URL(String(input)).pathname);
          return fetch(input, init);
        }) as typeof fetch,
      };
      // The same key and input name the same environment, so the rebuilt provider below reads
      // the run through an environment of the same identity.
      const createInput: Partial<CreateAgentEnvironmentInput> = {
        idempotencyKey: "sdk-retained-conformance-environment",
        profile: { name: "retained-conformance", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      };
      const sessionId = "sdk-retained-conformance-session";
      let controlRef: AgentExactRunControlRef | undefined;

      const report = await runSessionReplayConformance({
        name: "cli-bridge-claude-native",
        createProvider: () => createCliBridgeProvider(options),
        createInput,
        turn: {
          prompt: "evidence-case:retained conformance turn",
          sessionId,
          turnId: "sdk-retained-conformance-turn",
          executionId: "sdk-retained-conformance-run",
        },
        reconnect: async (reference) => {
          controlRef = reference.controlRef as AgentExactRunControlRef;
          const provider = createCliBridgeProvider(options);
          await provider.capabilities();
          const environment = await provider.create({
            name: "cli-bridge-claude-native-environment",
            ...createInput,
          } as CreateAgentEnvironmentInput);
          return environment.session!(reference.id, { controlRef });
        },
      });

      expect(report.checked, bridge.logs()).toEqual([
        "detach-control-reference",
        "competing-run-isolation",
        "stable-event-ids",
        "same-client-replay",
        "reconnected-replay",
      ]);
      expect(report.sessionId).toBe(sessionId);
      // The turn the suite judged ran in the runner's retained process, not one process per turn.
      expect(posts).not.toContain("/v1/chat/completions");
      expect(posts.filter((path) => path === "/v1/sessions")).toHaveLength(1);
      expect(posts.filter((path) => path === `/v1/sessions/${sessionId}/turns`)).toHaveLength(1);

      // The suite's cleanup destroys the environment, which leaves the session open on purpose.
      await closeExactCliBridgeSession(options, controlRef!);
      expect(posts.filter((path) => path === `/v1/sessions/${sessionId}/close`)).toHaveLength(1);
    } finally {
      await bridge.stop();
    }
  });
});
