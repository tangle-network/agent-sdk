import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  interactionResponseCommandDigest,
  tokenUsageCostStatus,
  type AgentEnvironment,
  type AgentEnvironmentEvent,
  type AgentExactRunControlRef,
  type AgentSession,
  type InteractionResponse,
} from "@tangle-network/agent-interface";
import { describe, expect, it } from "vitest";
import {
  cliBridgeControls,
  closeExactCliBridgeSession,
  createCliBridgeProvider,
  defaultCliBridgeCapabilities,
} from "@tangle-network/agent-provider-cli-bridge";
import { BRIDGE_START_MS, startActualBridge } from "./actual-bridge.js";

const actualBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;

const MODEL = "claude-code/requested-model";
// A local Bridge runs the runner with no jail, which is how a person's own machine serves Braid.
const LOCAL_BRIDGE = { BRIDGE_JAIL_MODE: "off" };
// A 1x1 PNG: the Bridge may read an image part's file to hand the runner a native image block.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

/** The assistant text of one run, in order. The fixture's own lines never appear in a raw event. */
function assistantText(events: readonly AgentEnvironmentEvent[]): string[] {
  return events.flatMap((event) => {
    const normalized = event.normalized;
    return normalized?.type === "message.part.updated" && normalized.part.type === "text"
      ? [normalized.part.text]
      : [];
  });
}

function runnerProcess(texts: readonly string[]): string | undefined {
  return texts.map((text) => /^retained-process:([0-9a-f]+) /u.exec(text)?.[1]).find(Boolean);
}

function sessionOf(
  environment: AgentEnvironment,
  reference: { controlRef?: unknown },
): { session: AgentSession; controlRef: AgentExactRunControlRef } {
  const controlRef = reference.controlRef as AgentExactRunControlRef | undefined;
  if (!controlRef) throw new Error("the actual Bridge returned no exact run reference");
  return { session: environment.session!(controlRef.sessionId, { controlRef }), controlRef };
}

actualBridge("a retained native session for a runner other than Pi", () => {
  // Before this, only a Pi route took the Bridge's retained native session. A Claude Code turn
  // ran as one process per turn through /v1/chat/completions: nothing could steer it, its
  // permission prompts were bypassed, and nothing the runner started outlived the turn.
  it("runs Claude Code turns in one retained process, steers a running turn and answers its permission prompt", async () => {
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
      const provider = createCliBridgeProvider(options);
      const capabilities = await provider.capabilities();
      expect(capabilities.interactions?.kinds, bridge.logs()).toContain("permission");
      const controls = cliBridgeControls(capabilities);
      expect(controls).toMatchObject({
        retainedSession: true,
        steer: true,
        nativeContinuation: true,
        inputParts: ["text", "file", "image"],
      });
      // Kinds are the Bridge's, so a kind it starts to advertise needs no provider release.
      expect(controls.interactionKinds).toEqual(capabilities.interactions?.kinds);

      const environment = await provider.create({
        idempotencyKey: "sdk-retained-every-runner-environment",
        profile: { name: "retained-every-runner", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      expect(cliBridgeControls(environment.capabilities!).steer).toBe(true);
      expect(environment.respondToInteraction).toBeTypeOf("function");

      const sessionId = "sdk-retained-every-runner-session";
      const { session, controlRef } = sessionOf(environment, await environment.dispatch!({
        prompt: "evidence-case:retained await-steer write retained-marker.txt",
        sessionId,
        turnId: "sdk-retained-every-runner-turn-1",
        executionId: "sdk-retained-every-runner-run-1",
        interactions: { permission: true },
      }));
      expect(session.steerRun).toBeTypeOf("function");

      const marker = "steer-marker-5f1c9e";
      const steer = {
        operationId: "sdk-retained-every-runner-steer",
        run: controlRef,
        message: `use ${marker}`,
        interrupt: false,
      };
      const acknowledgements: string[] = [];
      const firstEvents: AgentEnvironmentEvent[] = [];
      let prompts = 0;
      for await (const event of session.events({ since: "0" })) {
        firstEvents.push(event);
        const normalized = event.normalized;
        if (
          acknowledgements.length === 0 &&
          assistantText([event]).includes("retained-working")
        ) {
          // The turn is running and waits. The same operation sent twice reaches the runner once.
          acknowledgements.push((await session.steerRun!(steer)).status);
          acknowledgements.push((await session.steerRun!(steer)).status);
          // The Bridge has no interrupting steer; the provider says so and sends nothing.
          acknowledgements.push((await session.steerRun!({
            ...steer,
            operationId: "sdk-retained-every-runner-interrupt",
            interrupt: true,
          })).status);
          continue;
        }
        if (normalized?.type !== "interaction") continue;
        prompts += 1;
        const request = normalized.request;
        const binding = { ...request.binding, requestDigest: request.requestDigest };
        const response: InteractionResponse = {
          id: request.id,
          outcome: "accepted",
          data: { grant: ["allow_once"] },
        };
        await environment.respondToInteraction!({
          operationId: "sdk-retained-every-runner-permission",
          binding,
          response,
          commandDigest: interactionResponseCommandDigest({ binding, response }),
        });
      }
      const firstText = assistantText(firstEvents);
      expect(acknowledgements, bridge.logs()).toEqual(["queued", "replayed", "unsupported"]);
      // The steer text reached the same run, once: the runner echoes each steer it applies.
      expect(firstText.filter((text) => text.startsWith("retained-steered:")), bridge.logs())
        .toEqual([`retained-steered:use ${marker}`]);
      // The runner asked before it wrote, and the caller's answer is what let it write.
      expect(prompts).toBe(1);
      expect(firstText).toContain("retained-wrote:retained-marker.txt");
      expect(readFileSync(join(bridge.projectDir, "retained-marker.txt"), "utf8")).toBe("written");
      expect((await session.result()).success, bridge.logs()).toBe(true);
      // A run that has ended takes no steering.
      expect((await session.steerRun!({
        ...steer,
        operationId: "sdk-retained-every-runner-late-steer",
      })).status).toBe("not_live");

      const imagePath = join(bridge.projectDir, "retained-input.png");
      writeFileSync(imagePath, PNG);
      const second = sessionOf(environment, await environment.dispatch!({
        parts: [
          { type: "text", text: "evidence-case:retained describe the attached image" },
          { type: "image", path: imagePath, mediaType: "image/png", filename: "retained-input.png" },
        ],
        sessionId,
        turnId: "sdk-retained-every-runner-turn-2",
        executionId: "sdk-retained-every-runner-run-2",
        interactions: { permission: true },
      }));
      const secondEvents: AgentEnvironmentEvent[] = [];
      for await (const event of second.session.events({ since: "0" })) secondEvents.push(event);
      const secondText = assistantText(secondEvents);
      expect((await second.session.result()).success, bridge.logs()).toBe(true);
      // Both turns ran in the one process the session keeps, so what turn 1 started is still there.
      const process = runnerProcess(firstText);
      expect(process, JSON.stringify(firstText)).toBeDefined();
      expect(runnerProcess(secondText), JSON.stringify(secondText)).toBe(process);
      expect(secondText).toContain(`retained-process:${process} turn:2`);
      // The image part reached the runner: as a native image block, or as the path it can open.
      const received = secondText.find((text) => text.startsWith("retained-received:"));
      expect(received, JSON.stringify(secondText)).toMatch(/image:|retained-input\.png/u);

      // The session holds that process until it is closed. Closing ends it, and the session
      // then takes no further turn.
      const exited = join(bridge.projectDir, `retained-exit-${process}`);
      expect(existsSync(exited)).toBe(false);
      await closeExactCliBridgeSession(options, second.controlRef);
      expect(readFileSync(exited, "utf8"), bridge.logs()).toBe("2");
      await closeExactCliBridgeSession(options, second.controlRef);
      await expect(environment.dispatch!({
        prompt: "evidence-case:retained after close",
        sessionId,
        turnId: "sdk-retained-every-runner-turn-3",
        executionId: "sdk-retained-every-runner-run-3",
      })).rejects.toThrow(/closed/u);

      expect(posts).not.toContain("/v1/chat/completions");
      expect(posts.filter((pathname) => pathname === "/v1/sessions")).toHaveLength(1);
      // Two turns that ran and the one a closed session refused.
      expect(posts.filter((pathname) => pathname === `/v1/sessions/${sessionId}/turns`)).toHaveLength(3);
      expect(posts.filter((pathname) => pathname === `/v1/sessions/${sessionId}/close`)).toHaveLength(1);
      // Two for the repeated operation, one for the late steer, none for the interrupt.
      expect(posts.filter((pathname) => pathname === `/v1/sessions/${sessionId}/steer`)).toHaveLength(3);
      expect(existsSync(imagePath)).toBe(true);
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 60_000);

  // Claude Code prices its own process from token rates and reports the running total with each
  // result. The Bridge sends each result's share as an estimate beside `cost_known: false`. A
  // subscription seat is not billed per token, so the amount must reach a caller as an estimate
  // and never as `usage.cost`; a result with no price leaves the cost unknown.
  it("carries the runner's own price for a turn as an estimate, never as a cost", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    try {
      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: MODEL });
      await provider.capabilities();
      const environment = await provider.create({
        idempotencyKey: "sdk-retained-cost-environment",
        profile: { name: "retained-cost", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const sessionId = "sdk-retained-cost-session";
      const turn = async (number: number, prompt: string) => {
        const run = sessionOf(environment, await environment.dispatch!({
          prompt,
          sessionId,
          turnId: `sdk-retained-cost-turn-${number}`,
          executionId: `sdk-retained-cost-run-${number}`,
          interactions: { permission: true },
        }));
        const usages: NonNullable<AgentEnvironmentEvent["usage"]>[] = [];
        for await (const event of run.session.events({ since: "0" })) {
          if (event.usage !== undefined) usages.push(event.usage);
        }
        const result = await run.session.result();
        expect(result.success, bridge.logs()).toBe(true);
        return { usages, result, controlRef: run.controlRef };
      };

      // The stand-in reports its cache counters on these turns, as Claude Code does on every result;
      // without them the Bridge has no prompt-token count and sends no canonical usage.
      // Two priced turns in one process: each event carries that turn's share, not the running total.
      for (const number of [1, 2]) {
        const priced = await turn(number, `evidence-case:retained full-usage report-price ${number}`);
        expect(priced.usages, bridge.logs()).toHaveLength(1);
        expect(priced.usages[0]).toMatchObject({ inputTokens: 3, outputTokens: 5, costStatus: "estimated" });
        expect(priced.usages[0]!.estimatedCost).toBeCloseTo(0.0125, 10);
        expect(priced.usages[0]).not.toHaveProperty("cost");
        expect(tokenUsageCostStatus(priced.result.usage)).toBe("estimated");
        expect(priced.result.usage?.estimatedCost).toBeCloseTo(0.0125, 10);
        expect(priced.result.usage).not.toHaveProperty("cost");
      }

      // A result with tokens and no price: nothing is invented.
      const unpriced = await turn(3, "evidence-case:retained full-usage no price here");
      expect(unpriced.usages).toHaveLength(1);
      expect(unpriced.usages[0]).toMatchObject({ inputTokens: 3, outputTokens: 5 });
      expect(tokenUsageCostStatus(unpriced.usages[0])).toBe("unknown");
      expect(unpriced.usages[0]).not.toHaveProperty("estimatedCost");
      expect(unpriced.usages[0]).not.toHaveProperty("cost");
      expect(tokenUsageCostStatus(unpriced.result.usage)).toBe("unknown");
      expect(unpriced.result.usage).not.toHaveProperty("estimatedCost");

      await closeExactCliBridgeSession({ baseUrl: bridge.baseUrl, defaultModel: MODEL }, unpriced.controlRef);
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 60_000);

  // The Bridge binds a session id to the API that first used it. A consumer that adopts this
  // release with sessions already open meets that fence on their next turn.
  it("names the cause when a session that already has one-shot turns is sent to the native route", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    try {
      const sessionId = "sdk-retained-every-runner-adopted-session";
      const input = {
        idempotencyKey: "sdk-retained-every-runner-adopted-environment",
        profile: { name: "adopted", harness: "claude-code" as const },
        workspace: { cwd: { base: "host" as const, path: bridge.projectDir } },
      };
      const earlier = await createCliBridgeProvider({
        baseUrl: bridge.baseUrl,
        defaultModel: MODEL,
        capabilities: defaultCliBridgeCapabilities("claude-code"),
      }).create(input);
      const oneShot = await earlier.session!(sessionId).prompt({
        prompt: "evidence-case:unique",
        turnId: "sdk-retained-every-runner-adopted-turn-1",
        executionId: "sdk-retained-every-runner-adopted-run-1",
      });
      expect(oneShot.success, bridge.logs()).toBe(true);

      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: MODEL });
      expect(cliBridgeControls(await provider.capabilities()).retainedSession).toBe(true);
      const environment = await provider.create(input);
      await expect(environment.dispatch!({
        prompt: "evidence-case:retained continue",
        sessionId,
        turnId: "sdk-retained-every-runner-adopted-turn-2",
        executionId: "sdk-retained-every-runner-adopted-run-2",
        interactions: { permission: true },
      })).rejects.toThrow(/cannot start a native session: .*owned by the legacy session API/u);
      // The refusal leaves the environment usable: a new session id runs on the native route.
      const { session } = sessionOf(environment, await environment.dispatch!({
        prompt: "evidence-case:retained continue",
        sessionId: `${sessionId}-native`,
        turnId: "sdk-retained-every-runner-adopted-turn-3",
        executionId: "sdk-retained-every-runner-adopted-run-3",
        interactions: { permission: true },
      }));
      expect((await session.result()).success, bridge.logs()).toBe(true);
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);

  it("keeps a route one-shot when the caller declares a document with no native session", async () => {
    const bridge = await startActualBridge("claude", LOCAL_BRIDGE);
    const posts: string[] = [];
    try {
      const provider = createCliBridgeProvider({
        baseUrl: bridge.baseUrl,
        defaultModel: MODEL,
        capabilities: defaultCliBridgeCapabilities("claude-code"),
        fetch: async (input, init) => {
          if (init?.method === "POST") posts.push(new URL(String(input)).pathname);
          return fetch(input, init);
        },
      });
      const controls = cliBridgeControls(await provider.capabilities());
      expect(controls).toMatchObject({ retainedSession: false, steer: false, interactionKinds: [] });
      const environment = await provider.create({
        idempotencyKey: "sdk-retained-every-runner-one-shot-environment",
        profile: { name: "one-shot", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const session = environment.session!("sdk-retained-every-runner-one-shot-session");
      expect(session.steerRun).toBeUndefined();
      const result = await session.prompt({
        prompt: "evidence-case:unique",
        turnId: "sdk-retained-every-runner-one-shot-turn",
        executionId: "sdk-retained-every-runner-one-shot-run",
      });
      expect(result.success, bridge.logs()).toBe(true);
      expect(posts).toContain("/v1/chat/completions");
      expect(posts).not.toContain("/v1/sessions");
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);
});
