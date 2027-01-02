import { describe, expect, it } from "vitest";
import { canonicalCandidateDigest, type AgentEnvironmentEvent } from "@tangle-network/agent-interface";
const { createCliBridgeProvider } = await import(
  process.env.CLI_BRIDGE_PROVIDER_MODULE ?? "@tangle-network/agent-provider-cli-bridge"
) as typeof import("@tangle-network/agent-provider-cli-bridge");
import { BRIDGE_START_MS, startActualBridge } from "./actual-bridge.js";

if (process.env.CLI_BRIDGE_PROVIDER_MODULE && !process.env.CLI_BRIDGE_RUNTIME_MODULE) {
  throw new Error("packed provider evidence requires the installed Runtime consumer module");
}
const actualBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;
actualBridge("actual cli-bridge native response evidence", () => {
  it("delivers an authored Claude schema through retained native dispatch", async () => {
    const bridge = await startActualBridge("claude");
    const sessionSchemas: unknown[] = [];
    const posts: string[] = [];
    const outputSchema = {
      type: "object" as const,
      properties: { answer: { type: "number" } },
      required: ["answer"],
      additionalProperties: false,
    };
    try {
      const provider = createCliBridgeProvider({
        baseUrl: bridge.baseUrl,
        defaultModel: "claude-code/requested-model",
        fetch: async (input, init) => {
          if (init?.method === "POST") {
            const pathname = new URL(String(input)).pathname;
            posts.push(pathname);
            if (pathname === "/v1/sessions" && typeof init.body === "string")
              sessionSchemas.push(JSON.parse(init.body).provider_options?.outputSchema);
          }
          return fetch(input, init);
        },
      });
      const env = await provider.create({
        idempotencyKey: "sdk-structured-output-environment",
        profile: { name: "structured-output", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
        providerOptions: { outputSchema },
      });
      const reference = await env.dispatch!({
        prompt: "evidence-case:structured",
        sessionId: "sdk-structured-output-session",
        executionId: "sdk-structured-output-run",
        turnId: "sdk-structured-output-turn",
      });
      if (!reference.controlRef) throw new Error("native Claude returned no exact run reference");
      const session = env.session!(reference.controlRef.sessionId, { controlRef: reference.controlRef });
      const result = await session.result();
      expect(result.success, bridge.logs()).toBe(true);
      expect(sessionSchemas).toEqual([outputSchema]);
      expect(posts).not.toContain("/v1/chat/completions");
      expect(result.events?.map((event) => event.normalized)).toContainEqual({
        type: "raw",
        backend: "claude-code",
        event: {
          type: "structured_output",
          data: { schemaDigest: canonicalCandidateDigest(outputSchema), value: { answer: 42 } },
        },
      });
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);

  it.each(["unique", "missing", "synthetic", "application-json", "conflict", "ring-conflict", "duplicate", "partial", "estimated", "zero"])(
    "retains %s evidence through the actual child, HTTP and replay", async (scenario) => {
    const bridge = await startActualBridge("claude");
    try {
      const options = { baseUrl: bridge.baseUrl, defaultModel: "claude-code/requested-model" };
      const provider = createCliBridgeProvider(options);
      const environment = await provider.create({
        idempotencyKey: "sdk-provider-evidence-environment",
        profile: { name: "evidence", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const reference = await environment.dispatch!({
        prompt: `evidence-case:${scenario}`, sessionId: "sdk-evidence-session",
        executionId: "sdk-evidence-run", turnId: "sdk-evidence-turn",
      });
      const ref = reference.controlRef;
      if (!ref) throw new Error("actual Bridge returned no control reference");
      const session = environment.session!(ref.sessionId, { controlRef: ref });
      const result = await session.result();
      expect(result.success, bridge.logs()).toBe(true);
      const metadata = result.metadata ?? {};
      const rawUsage = metadata.provider_usage as Record<string, unknown>;
      expect(rawUsage).toBeDefined();
      if (["missing", "synthetic", "application-json"].includes(scenario)) {
        expect(metadata.provider_model).toBeUndefined();
        expect(metadata.provider_models).toBeUndefined();
      } else if (["conflict", "ring-conflict"].includes(scenario)) {
        expect(metadata.provider_model).toBeUndefined();
        expect(metadata.provider_models).toEqual(["provider-observed", "other-observation"]);
      } else {
        expect(metadata.provider_model).toBe("provider-observed");
        expect(metadata.provider_models).toEqual(["provider-observed"]);
      }
      if (scenario === "partial") {
        expect(rawUsage.estimated).toBe(false);
        expect(rawUsage.prompt_tokens).toBeUndefined();
        expect(rawUsage.completion_tokens).toBe(11);
        expect(rawUsage.fresh_input_tokens).toBe(3);
        expect(result.usage).toBeUndefined();
      } else if (scenario === "estimated") {
        expect(rawUsage.estimated).toBe(true);
        expect(result.usage?.tokensKnown).toBe(false);
      } else {
        const inputTokens = scenario === "zero" ? 0 : 15;
        const outputTokens = scenario === "zero" ? 0 : 11;
        expect(rawUsage).toMatchObject({ prompt_tokens: inputTokens, completion_tokens: outputTokens, estimated: false });
        expect(result.usage).toMatchObject({ inputTokens, outputTokens });
        expect(rawUsage.cost).toBeUndefined();
      }
      // An estimate or a partial receipt is no measured total, so each event that carries one says so.
      const estimates = result.events?.filter(event =>
        (event.providerEvent as { usage?: { estimated?: unknown } } | undefined)?.usage?.estimated === true) ?? [];
      expect(estimates.length > 0).toBe(scenario === "estimated");
      expect(estimates.every(event => event.data.tokensKnown === false)).toBe(true);
      expect(result.events?.some(event => event.data.tokensKnown === false)).toBe(["estimated", "partial"].includes(scenario));
      expect((await environment.observe!()).modelUsage?.state)
        .toBe(["estimated", "partial"].includes(scenario) ? "unavailable" : "known");
      if (scenario === "ring-conflict") {
        expect(result.events).toHaveLength(1024);
        expect(result.events?.some(event => event.data.provider_models !== undefined)).toBe(false);
      }
      const reconstructed = await createCliBridgeProvider(options).get(environment.id);
      const replay = await reconstructed.session!(ref.sessionId, { controlRef: ref }).result();
      expect(replay.metadata).toEqual(result.metadata);
      expect(replay.usage).toEqual(result.usage);
      if (process.env.CLI_BRIDGE_RUNTIME_MODULE) {
        const { reconnectRetainedRun } = await import(process.env.CLI_BRIDGE_RUNTIME_MODULE);
        const retained = await reconnectRetainedRun({ provider: createCliBridgeProvider(options), controlRef: ref });
        const preserved = await retained.result();
        expect(preserved.metadata).toEqual(result.metadata);
        expect(preserved.usage).toEqual(result.usage);
        expect(preserved.text).toEqual(result.text);
        expect(preserved.success).toBe(result.success);
        expect(evidenceEvents(preserved.events)).toEqual(evidenceEvents(result.events));
      }
    } finally {
      await bridge.stop();
    }
  }, 120_000);
});

actualBridge("actual OpenCode incremental usage coverage", () => {
  it.each(["partial-deltas", "complete-deltas"])("retains %s across ring eviction and cumulative HTTP result", async scenario => {
    const bridge = await startActualBridge("opencode");
    try {
      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: "opencode/fixture-provider/requested" });
      const environment = await provider.create({
        idempotencyKey: `sdk-${scenario}-environment`, profile: { name: "incremental", harness: "opencode" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const session = environment.session!(`sdk-${scenario}-session`);
      const result = await session.prompt({
        prompt: `evidence-case:${scenario}`, turnId: `sdk-${scenario}-turn`, executionId: `sdk-${scenario}-run`,
      });
      expect(result.success, bridge.logs()).toBe(true);
      const usage = result.metadata?.provider_usage as Record<string, unknown>;
      expect(usage.completion_tokens).toBe(5);
      expect(usage.estimated).toBeUndefined();
      expect(result.metadata?.provider_model).toBeUndefined();
      expect(result.events).toHaveLength(1024);
      const receipts = result.events?.filter(event => event.type === "usage");
      expect(receipts).toHaveLength(0);
      expect(result.events?.at(-1)?.usageMode).toBe("cumulative");
      if (scenario === "partial-deltas") {
        expect(usage.prompt_tokens).toBeUndefined();
        expect(result.usage).toBeUndefined();
      } else {
        expect(usage.prompt_tokens).toBe(6);
        expect(result.usage).toMatchObject({ inputTokens: 6, outputTokens: 5 });
      }
      // The retained reader gets original deltas, without the prompt path's aggregate HTTP replacement.
      const replay = await session.result();
      const retainedUsage = replay.metadata?.provider_usage as Record<string, unknown>;
      expect(replay.success).toBe(true);
      expect(retainedUsage.completion_tokens).toBe(5);
      expect(retainedUsage.estimated).toBeUndefined();
      expect(replay.events).toHaveLength(1024);
      expect(replay.events?.some(event => event.type === "usage")).toBe(false);
      expect(replay.events?.at(-1)?.usageMode).toBeUndefined();
      if (scenario === "partial-deltas") {
        expect(retainedUsage.prompt_tokens).toBeUndefined();
        expect(replay.usage).toBeUndefined();
      } else {
        expect(retainedUsage.prompt_tokens).toBe(6);
        expect(replay.usage).toMatchObject({ inputTokens: 6, outputTokens: 5 });
      }
    } finally {
      await bridge.stop();
    }
  }, 120_000);
});

actualBridge("actual cli-bridge subscription refusal", () => {
  it("keeps the same subscription remedy on a refused dispatch and a failed status event", async () => {
    const bridge = await startActualBridge("claude", { BRIDGE_SUBSCRIPTIONS_ONLY: "on" });
    try {
      const provider = createCliBridgeProvider({ baseUrl: bridge.baseUrl, defaultModel: "claude-code/requested-model" });
      const create = (idempotencyKey: string) => provider.create({
        idempotencyKey, profile: { name: "subscription", harness: "claude-code" },
        workspace: { cwd: { base: "host", path: bridge.projectDir } },
      });
      const environment = await create("sdk-subscription-environment");
      // Runtime discovers the native route before dispatch. A one-shot client receives the refusal via SSE.
      const capabilities = await provider.capabilities();
      expect(capabilities.sessions?.continue).toBe(true);
      const retained = await create("sdk-subscription-retained");
      const remediation = { cause: "provider_unresolved", fix: "claude auth login", harness: "claude-code", provider: null };
      await expect(retained.dispatch!({
        prompt: "evidence-case:unique", turnId: "blocked-turn", sessionId: "blocked-session", executionId: "blocked-run",
      })).rejects.toMatchObject({
        errorCode: "subscription_required", status: 403, providerDispatch: "not_started", remediation,
      });
      const result = await environment.session!("sdk-subscription-session").prompt({
        prompt: "evidence-case:unique", turnId: "sdk-subscription-turn", executionId: "sdk-subscription-run",
      });
      expect(result.success, bridge.logs()).toBe(false);
      const failed = result.events?.find(event => event.data.status === "failed");
      expect(failed?.data, JSON.stringify(result.events)).toMatchObject({
        errorCode: "subscription_required",
        statusCode: 403,
        remediation,
      });
      expect(result.error).toContain("Subscription authentication is required");
    } finally {
      await bridge.stop();
    }
  }, BRIDGE_START_MS + 45_000);
});

/** Replays regenerate presentation IDs/timestamps; evidence and its exact execution binding persist. */
function evidenceEvents(events: AgentEnvironmentEvent[] | undefined) {
  return events?.flatMap(event => {
    const rawUsage = (event.providerEvent as { usage?: unknown } | undefined)?.usage;
    if (!event.usage && !rawUsage && !event.data.provider_models) return [];
    return [{
      id: event.id, runId: event.data.runId, executionId: event.data.executionId, sessionId: event.data.sessionId,
      provider_models: event.data.provider_models, provider_model: event.data.provider_model,
      usage: event.usage, usageMode: event.usageMode, provider_usage: rawUsage,
    }];
  });
}
