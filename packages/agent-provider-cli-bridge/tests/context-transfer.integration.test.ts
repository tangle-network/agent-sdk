import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalAgentProfileDigest,
  createContextTransferRequest,
  portableContextPlanDigest,
  portableConversationContextDigest,
  type AgentEnvironment,
  type AgentProfile,
  type AgentTurnResult,
  type ContextTransferRequest,
} from "@tangle-network/agent-interface";
import { describe, expect, it } from "vitest";
import { createCliBridgeProvider } from "@tangle-network/agent-provider-cli-bridge";
import { BRIDGE_START_MS, startActualBridge } from "./actual-bridge.js";

const actualBridge = process.env.CLI_BRIDGE_INTEGRATION_ROOT?.trim() ? describe : describe.skip;

// The Bridge offers a Claude Code history import only for a version it has proven, so the
// stand-in reports one of them.
const PROVEN_CLAUDE_CODE = "2.1.334 (Claude Code)";
const OMITTED = "Omitted source note 9d3f.";
const SELECTED_USER = "Selected user part 74f2.";
const SELECTED_ASSISTANT = "Selected assistant acknowledgement c184.";

const destinationProfile: AgentProfile = {
  name: "model-switch-destination",
  harness: "claude-code",
  model: { provider: "anthropic", default: "sonnet" },
};

/** One earlier conversation, with one message left out, bound for a fresh session on another model. */
function importRequest(cwd: string): ContextTransferRequest {
  const boundary = {
    runId: "source-run",
    messageId: "source-assistant",
    provider: "cli-bridge",
    environmentId: "source-environment",
    sessionId: "source-session",
    executionId: "source-execution",
    requestDigest: `sha256:${"a".repeat(64)}` as const,
  };
  const omitted = {
    id: "source-omitted",
    role: "user" as const,
    parts: [{ type: "text" as const, text: OMITTED }],
    timestamp: "2026-08-01T19:59:59.000Z",
  };
  const selected = [
    {
      id: "source-user",
      role: "user" as const,
      parts: [{ type: "text" as const, text: SELECTED_USER }],
      timestamp: "2026-08-01T20:00:00.000Z",
    },
    {
      id: "source-assistant",
      role: "assistant" as const,
      parts: [{ type: "text" as const, text: SELECTED_ASSISTANT }],
      timestamp: "2026-08-01T20:00:01.000Z",
    },
  ];
  const sourceMaterial = {
    source: boundary,
    completeness: "complete" as const,
    messages: [omitted, ...selected],
    attachments: [],
  };
  const source = { ...sourceMaterial, digest: portableConversationContextDigest(sourceMaterial) };
  const contextMaterial = {
    source: boundary,
    completeness: "partial" as const,
    messages: selected,
    attachments: [],
  };
  const context = { ...contextMaterial, digest: portableConversationContextDigest(contextMaterial) };
  const reason = "Not selected for this handoff.";
  const planMaterial = {
    planId: "model-switch-plan",
    source,
    destination: {
      runner: "claude-code",
      provider: "cli-bridge",
      sessionId: "model-switch-session",
      runId: "model-switch-first-run",
      executionId: "model-switch-first-execution",
      model: "sonnet",
      profileDigest: canonicalAgentProfileDigest(destinationProfile),
    },
    messages: [
      { messageId: omitted.id, action: "omit" as const, reason, parts: [{ partIndex: 0, action: "omit" as const, reason }] },
      ...selected.map((message) => ({
        messageId: message.id,
        action: "include" as const,
        parts: message.parts.map((_, partIndex) => ({ partIndex, action: "include" as const })),
      })),
    ],
    context,
    requiresAcceptance: true,
  };
  const plan = { ...planMaterial, digest: portableContextPlanDigest(planMaterial) };
  return createContextTransferRequest({
    operationId: "model-switch-operation",
    plan,
    profile: destinationProfile,
    workspace: { cwd: { base: "host" as const, path: cwd } },
    acceptance: { planDigest: plan.digest, acceptedAt: new Date().toISOString(), acceptedBy: "policy" as const },
  });
}

async function dispatchResult(
  environment: AgentEnvironment,
  turn: Parameters<NonNullable<AgentEnvironment["dispatch"]>>[0],
): Promise<AgentTurnResult> {
  const reference = await environment.dispatch!(turn);
  const controlRef = reference.controlRef;
  if (!controlRef) throw new Error("actual Bridge returned no control reference");
  return environment.session!(controlRef.sessionId, { controlRef }).result();
}

actualBridge("a conversation imported into a fresh session on a route that offers a native session", () => {
  // A retained Claude Code session is bound to one model, so a caller switches model by importing
  // the conversation into a fresh session: `provider.contextTransfer.transfer`, then
  // `provider.get(id, { contextTransfer })`, then that session's first turn. The capability
  // document selects the retained native route for every runner that offers one, and the attached
  // environment took it too. The Bridge admits an imported session's turns on its one-shot route
  // only, so the first turn after a switch was refused: 409, "already owned by the legacy session
  // API and cannot be used by the retained session API".
  it("runs the imported session's first turn, one-shot, in the session the import wrote", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "sdk-claude-config-"));
    const bridge = await startActualBridge(
      "claude",
      { BRIDGE_JAIL_MODE: "off", CLAUDE_CONFIG_DIR: configDir },
      { claudeVersion: PROVEN_CLAUDE_CODE },
    );
    const posts: string[] = [];
    try {
      const provider = createCliBridgeProvider({
        baseUrl: bridge.baseUrl,
        defaultModel: "claude-code/anthropic/sonnet",
        fetch: (async (input, init) => {
          if (init?.method === "POST") posts.push(new URL(String(input)).pathname);
          return fetch(input, init);
        }) as typeof fetch,
      });
      // The route still offers a native session to a session that was not imported, and, for
      // this proven version, the import itself.
      const route = await provider.capabilities();
      expect(route.nativeContinuation, bridge.logs()).toBeDefined();
      expect(route.contextTransfer, bridge.logs()).toMatchObject({ freshSession: true, attach: true });

      const request = importRequest(bridge.projectDir);
      const transfer = await provider.contextTransfer!.transfer(request);
      expect(transfer.status, `${JSON.stringify(transfer)}\n${bridge.logs()}`).toBe("accepted");
      const environmentId = (transfer as { environmentId?: string }).environmentId;
      if (environmentId === undefined) throw new Error("the accepted transfer names no environment");

      const environment = await provider.get!(environmentId, { contextTransfer: request });
      if (!environment) throw new Error("the provider did not attach the accepted transfer");
      const first = await dispatchResult(environment, {
        // The stand-in answers this marker with the native session its process resumed.
        prompt: "First destination user turn e083. evidence-case:mounted",
        sessionId: request.plan.destination.sessionId,
        turnId: request.plan.destination.runId,
        executionId: request.plan.destination.executionId,
        contextTransfer: request,
      });
      expect(first.success, `${first.error}\n${bridge.logs()}`).toBe(true);

      // The runner resumed a native session, and it is the one the import wrote: its history
      // holds the selected turns and not the omitted one.
      const resumed = /resumed=(\S+) mounted=/u.exec(first.text)?.[1];
      expect(resumed, first.text).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
      const projects = join(configDir, "projects");
      const history = readdirSync(projects)
        .map((project) => join(projects, project, `${resumed}.jsonl`))
        .find((path) => existsSync(path));
      if (history === undefined) throw new Error(`no imported history for ${resumed} under ${projects}`);
      const written = readFileSync(history, "utf8");
      expect(written).toContain(SELECTED_USER);
      expect(written).toContain(SELECTED_ASSISTANT);
      expect(written).not.toContain(OMITTED);

      // The turn ran one-shot and asked for no native session, and the environment's own
      // document says what it does, so a caller offers no steer or interaction there.
      expect(posts).toContain("/v1/chat/completions");
      expect(posts).not.toContain("/v1/sessions");
      expect(environment.capabilities.nativeContinuation).toBeUndefined();
      expect(environment.capabilities.interactions).toBeUndefined();
      expect(environment.capabilities.contextTransfer).toMatchObject({ attach: true });
    } finally {
      await bridge.stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  }, BRIDGE_START_MS + 60_000);
});
