import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentEnvironment,
  AgentEnvironmentEvent,
  AgentExactRunControlRef,
} from "@tangle-network/agent-interface";
import type { CreateAgentEnvironmentInput } from "@tangle-network/agent-interface/environment-provider";
import { runSessionReplayConformance } from "@tangle-network/agent-provider-testkit";
import { describe, expect, it } from "vitest";
import {
  closeExactCliBridgeSession,
  createCliBridgeProvider,
} from "@tangle-network/agent-provider-cli-bridge";
import { startActualBridge } from "./actual-bridge.js";

const actualBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;

const MODEL = "claude-code/requested-model";
const LOCAL_BRIDGE = { BRIDGE_JAIL_MODE: "off" };

actualBridge("testkit conformance on a Claude Code native session", () => {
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

  // A person's own Bridge runs with their configuration (BRIDGE_HOST_CONFIGURATION=user). A caller
  // that names no mode gets the Bridge's, and the Bridge reports which one it applied. The create
  // digest it reports must still be the digest of what the caller sent: this provider refuses a
  // session whose digest is not its own request's, so a digest that takes in the server's mode
  // fails every turn. The provider does not send the mode to make the two agree.
  it("keeps one retained session across two turns on a Bridge that runs with its user's configuration", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "agent-sdk-user-bridge-")));
    const bridge = await startActualBridge("claude", { ...LOCAL_BRIDGE, BRIDGE_HOST_CONFIGURATION: "user", HOME: home });
    const creates: Record<string, unknown>[] = [];
    try {
      const options = {
        baseUrl: bridge.baseUrl,
        defaultModel: MODEL,
        fetch: (async (input, init) => {
          if (init?.method === "POST" && new URL(String(input)).pathname === "/v1/sessions") {
            creates.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          }
          return fetch(input, init);
        }) as typeof fetch,
      };
      const createInput: CreateAgentEnvironmentInput = {
        idempotencyKey: "sdk-user-bridge-environment",
        profile: { name: "user-bridge", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      };
      const sessionId = "sdk-user-bridge-session";
      const runTurn = async (
        environment: AgentEnvironment,
        turn: number,
      ): Promise<{ controlRef: AgentExactRunControlRef; texts: string[] }> => {
        const reference = await environment.dispatch!({
          prompt: `evidence-case:retained user bridge turn ${turn}`,
          sessionId,
          turnId: `sdk-user-bridge-turn-${turn}`,
          executionId: `sdk-user-bridge-run-${turn}`,
          interactions: { permission: true },
        });
        const controlRef = reference.controlRef as AgentExactRunControlRef;
        const session = environment.session!(sessionId, { controlRef });
        const events: AgentEnvironmentEvent[] = [];
        for await (const event of session.events({ since: "0" })) events.push(event);
        expect((await session.result()).success, bridge.logs()).toBe(true);
        const texts = events.flatMap((event) => {
          const normalized = event.normalized;
          return normalized?.type === "message.part.updated" && normalized.part.type === "text"
            ? [normalized.part.text]
            : [];
        });
        return { controlRef, texts };
      };
      const runnerProcess = (texts: readonly string[]): string | undefined =>
        texts.map((text) => /^retained-process:([0-9a-f]+) /u.exec(text)?.[1]).find(Boolean);

      // Create and the first turn.
      const provider = createCliBridgeProvider(options);
      await provider.capabilities();
      const environment = await provider.create(createInput);
      const first = await runTurn(environment, 1);
      expect(first.texts, bridge.logs()).toContain(`retained-process:${runnerProcess(first.texts)} turn:1`);

      // View: the Bridge applied its user's configuration, which the caller never named.
      const view = await (await fetch(`${bridge.baseUrl}/v1/sessions/${sessionId}`)).json() as Record<string, unknown>;
      expect(view.host_configuration, JSON.stringify(view)).toBe("user");
      expect(creates.length).toBeGreaterThan(0);
      for (const create of creates) expect(create).not.toHaveProperty("host_configuration");

      // A second turn through a provider rebuilt from nothing, which reads the session before it
      // dispatches: same session, same runner process.
      const rebuiltProvider = createCliBridgeProvider(options);
      await rebuiltProvider.capabilities();
      const rebuilt = await rebuiltProvider.create(createInput);
      expect(rebuilt.id).toBe(environment.id);
      const second = await runTurn(rebuilt, 2);
      expect(runnerProcess(second.texts), JSON.stringify(second.texts)).toBe(runnerProcess(first.texts));
      expect(second.texts).toContain(`retained-process:${runnerProcess(first.texts)} turn:2`);
      for (const create of creates) expect(create).not.toHaveProperty("host_configuration");

      await closeExactCliBridgeSession(options, second.controlRef);
    } finally {
      await bridge.stop();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});
