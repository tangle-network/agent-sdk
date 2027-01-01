import { createHash } from "node:crypto";
import type {
  AgentProfile,
  AgentProfileRef,
  InputPart,
  TokenUsage,
} from "@tangle-network/agent-interface";
import {
  AgentExactRunControlRefSchema, AgentRuntimeAttachmentsSchema,
  CONTRACT_MAX_ARRAY_LENGTH,
  RequestedInteractionsSchema,
  WorkspaceRequestSchema,
  workspaceCwdPathForBase,
} from "@tangle-network/agent-interface";
import type {
  AgentRuntimeAttachments,
  AgentTurnInput,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import type { CliBridgeRun, CliBridgeRunSnapshot } from "./retained-run-state.js";

const runtimeCoordinationEnvName = "AGENT_RUNTIME_COORDINATION_TOKEN";

/**
 * The Bridge's `runtime_attachments` field: the environment's attachments, with a turn's own
 * attachments mounted over them by alias, as Agent Runtime merges its defaults under a turn's.
 */
function runtimeAttachmentsField(
  environment: AgentRuntimeAttachments | undefined,
  turn?: AgentRuntimeAttachments,
) {
  const created = environment === undefined
    ? undefined
    : AgentRuntimeAttachmentsSchema.parse(environment);
  if (turn === undefined) return created === undefined ? {} : { runtime_attachments: created };
  const mcp = { ...created?.mcp, ...turn.mcp };
  return { runtime_attachments: AgentRuntimeAttachmentsSchema.parse({ mcp }) };
}

/**
 * Split a turn's runtime attachments off its provider options.
 *
 * Agent Runtime names a turn's attachments in `providerOptions.backend.runtimeAttachments`, the
 * prompt-backend field it also sends to a sandbox. It does so when it dispatches into an
 * environment it reloaded by id, which no longer carries the create input that mounted its
 * coordination tools. Those attachments name secret-refs under credential-bearing keys such as
 * `headers.Authorization`. The Bridge validates those only in its `runtime_attachments` field and
 * refuses a request whose metadata or `provider_options` contains such a key. The rest of the
 * provider options travel as before.
 */
function splitTurnRuntimeAttachments(turn: AgentTurnInput): {
  readonly providerOptions?: Record<string, unknown>;
  readonly runtimeAttachments?: AgentRuntimeAttachments;
} {
  const providerOptions = turn.providerOptions;
  const backend = providerOptions?.backend;
  if (
    providerOptions === undefined ||
    !backend || typeof backend !== "object" || Array.isArray(backend) ||
    (backend as Record<string, unknown>).runtimeAttachments === undefined
  ) {
    return providerOptions === undefined ? {} : { providerOptions };
  }
  const { runtimeAttachments, ...backendOptions } = backend as Record<string, unknown>;
  const { backend: _backend, ...otherOptions } = providerOptions;
  const remaining = Object.keys(backendOptions).length > 0
    ? { ...otherOptions, backend: backendOptions }
    : otherOptions;
  return {
    ...(Object.keys(remaining).length > 0 ? { providerOptions: remaining } : {}),
    runtimeAttachments: AgentRuntimeAttachmentsSchema.parse(runtimeAttachments),
  };
}

export function toChatCompletionsBody(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  turn: AgentTurnInput,
  coordinates: {
    readonly runId: string;
    readonly provider: string;
    readonly environmentId: string;
    readonly sessionId: string;
    readonly executionId: string;
  },
): Record<string, unknown> {
  const profile = inlineProfile(environmentInput.profile);
  const execution = executionFromInput(options, environmentInput);
  const workspaceCwd = bridgeWorkspaceCwd(environmentInput);
  const interactions = turn.interactions === undefined
    ? undefined
    : RequestedInteractionsSchema.parse(turn.interactions);
  const { providerOptions, runtimeAttachments } = splitTurnRuntimeAttachments(turn);
  return {
    model: resolveBridgeModel(options, environmentInput, turn, profile),
    messages: messagesFromTurn(turn),
    stream: true,
    ...(turn.toolChoice === undefined ? {} : { tool_choice: turn.toolChoice }),
    session_id: coordinates.sessionId,
    run_id: coordinates.runId,
    provider: coordinates.provider,
    environment_id: coordinates.environmentId,
    execution_id: coordinates.executionId,
    ...(options.defaultMode ? { mode: options.defaultMode } : {}),
    ...(profile ? { agent_profile: profile } : {}),
    ...(profile?.model?.reasoningEffort
      ? { effort: profile.model.reasoningEffort }
      : {}),
    ...(environmentInput.env ? { env: environmentInput.env } : {}),
    ...(workspaceCwd === undefined ? {} : { cwd: workspaceCwd }),
    ...(execution ? { execution } : {}),
    ...(interactions === undefined ? {} : { interactions }),
    ...runtimeAttachmentsField(environmentInput.runtimeAttachments, runtimeAttachments),
    ...(turn.contextTransfer === undefined
      ? {}
      : { context_transfer: turn.contextTransfer }),
    metadata: {
      ...(environmentInput.metadata ?? {}),
      ...(turn.context ?? {}),
      ...(providerOptions ?? {}),
    },
  };
}

export function resolveBridgeModel(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  turn: AgentTurnInput,
  profile: AgentProfile | undefined,
): string {
  const harness = environmentInput.backend ?? profile?.harness;
  const model = turn.model ?? options.defaultModel ?? profile?.model?.default;
  const provider = profile?.model?.provider;
  if (!harness) {
    if (model) return model;
    throw new Error(
      "createCliBridgeProvider requires an explicit bridge model or a profile/backend harness",
    );
  }
  if (!model || model === harness) return harness;
  if (model.startsWith(`${harness}/`)) return model;
  if (model.includes("/")) return `${harness}/${model}`;
  if (provider) return `${harness}/${provider}/${model}`;
  return `${harness}/${model}`;
}

/**
 * The create request of a native session, which the Bridge keeps as the session's identity.
 *
 * It leaves out the environment's metadata: that labels one environment, and a session outlives
 * it. A graph node that resumes its session does so from a new environment with new labels.
 */
export function toRetainedSessionBody(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  profile: AgentProfile | undefined,
  sessionId: string,
  model: string,
): Record<string, unknown> {
  const execution = retainedExecutionFromInput(options, environmentInput);
  const workspaceCwd = bridgeWorkspaceCwd(environmentInput);
  const env = { ...environmentInput.env };
  delete env[runtimeCoordinationEnvName];
  return {
    id: sessionId,
    model,
    interaction_policy: options.interactionPolicy ?? "interactive",
    ...(options.defaultMode ? { mode: options.defaultMode } : {}),
    ...(workspaceCwd === undefined ? {} : { cwd: workspaceCwd }),
    ...(execution !== undefined ? { execution } : {}),
    ...(profile ? { agent_profile: profile } : {}),
    ...(environmentInput.env === undefined ? {} : { env }),
    ...(environmentInput.providerOptions !== undefined
      ? { provider_options: environmentInput.providerOptions }
      : {}),
    ...runtimeAttachmentsField(environmentInput.runtimeAttachments),
  };
}

/**
 * Encode the exact retained turn contract without moving posture into metadata.
 *
 * A turn's runtime attachments replace the session's create-time attachments for the native
 * process the turn starts, so they are sent over the environment's own attachments.
 */
export function toRetainedTurnBody(
  turn: AgentTurnInput,
  run: CliBridgeRun,
  providerName: string,
  environment?: Pick<CreateAgentEnvironmentInput, "env" | "runtimeAttachments">,
): Record<string, unknown> {
  assertRetainedTurnInputSupported(turn);
  const { providerOptions, runtimeAttachments } = splitTurnRuntimeAttachments(turn);
  const interactions = RequestedInteractionsSchema.parse(turn.interactions ?? {});
  const content: Record<string, unknown> = {};
  if (turn.prompt !== undefined) {
    if (turn.prompt.length === 0) {
      throw new Error("cli-bridge retained sessions require a non-empty message");
    }
    content.message = turn.prompt;
  }
  if (turn.parts !== undefined) {
    if (turn.parts.length === 0) {
      throw new Error("cli-bridge retained sessions require non-empty input parts");
    }
    content.parts = turn.parts;
  }
  if (turn.prompt === undefined && turn.parts === undefined) {
    throw new Error("cli-bridge retained sessions require a non-empty message or input parts");
  }
  // The Bridge lifts this one reserved value out of live turn env before durable admission.
  const coordinationBearer = environment?.env?.[runtimeCoordinationEnvName];
  return {
    ...content,
    turn_id: run.turnId,
    ...(turn.toolChoice === undefined ? {} : { tool_choice: turn.toolChoice }),
    execution_id: run.executionId,
    run_id: run.id,
    provider: providerName,
    environment_id: run.environmentId,
    ...(turn.interactions === undefined ? {} : { interactions }),
    ...(turn.contextTransfer === undefined
      ? {}
      : { context_transfer: turn.contextTransfer }),
    ...(turn.context !== undefined ? { context: turn.context } : {}),
    ...(providerOptions !== undefined ? { provider_options: providerOptions } : {}),
    ...(coordinationBearer === undefined
      ? {}
      : { env: { [runtimeCoordinationEnvName]: coordinationBearer } }),
    ...runtimeAttachmentsField(environment?.runtimeAttachments, runtimeAttachments),
  };
}

function assertRetainedTurnInputSupported(turn: AgentTurnInput): void {
  const unsupported: string[] = [];
  if (turn.timeoutMs !== undefined) unsupported.push("timeoutMs");
  if (turn.controlRef !== undefined) unsupported.push("controlRef");
  if (turn.nativeContinuation !== undefined) unsupported.push("nativeContinuation");
  // `detach` controls the provider's response reader. The bridge request stays unchanged.
  // The streaming path rejects detached turns before it calls this encoder.
  if (unsupported.length > 0) {
    throw new Error(
      `cli-bridge retained turns cannot represent ${unsupported.join(", ")}`,
    );
  }
}

/** Keep task messages separate from the profile's harness-owned prompt controls. */
function messagesFromTurn(turn: AgentTurnInput): Array<Record<string, unknown>> {
  return [{ role: "user", content: contentFromTurn(turn) }];
}

function contentFromTurn(turn: AgentTurnInput): string | InputPart[] {
  if (turn.parts) return turn.parts;
  return turn.prompt ?? "";
}

export function inlineProfile(profile: AgentProfileRef): AgentProfile | undefined {
  return typeof profile === "string" ? undefined : profile;
}

function executionFromInput(
  options: CliBridgeProviderOptions,
  input: CreateAgentEnvironmentInput,
): CliBridgeProviderOptions["defaultExecution"] | undefined {
  if (options.defaultExecution) return options.defaultExecution;
  if (!input.workspace?.repoUrl) return undefined;
  return {
    kind: "sandbox",
    repoUrl: input.workspace.repoUrl,
    ...(input.workspace.gitRef ? { gitRef: input.workspace.gitRef } : {}),
  };
}

function retainedExecutionFromInput(
  options: CliBridgeProviderOptions,
  input: CreateAgentEnvironmentInput,
): CliBridgeProviderOptions["defaultExecution"] | undefined {
  const unsupported: string[] = [];
  if (typeof input.profile === "string") unsupported.push("named profile");
  if (input.workspace?.environment !== undefined) unsupported.push("workspace.environment");
  if (input.workspace?.image !== undefined) unsupported.push("workspace.image");
  if (input.workspace?.repoUrl !== undefined) unsupported.push("workspace.repoUrl");
  if (input.workspace?.gitRef !== undefined) unsupported.push("workspace.gitRef");
  if (input.workspace?.providerOptions !== undefined) {
    unsupported.push("workspace.providerOptions");
  }
  if (input.resources !== undefined) unsupported.push("resources");
  if (input.secrets !== undefined) unsupported.push("secrets");
  if (unsupported.length > 0) {
    throw new Error(
      `cli-bridge retained sessions cannot represent ${unsupported.join(", ")}`,
    );
  }
  const execution = executionFromInput(options, input);
  if (execution?.kind === "sandbox") {
    throw new Error(
      "cli-bridge retained sessions cannot execute in a sandbox; use one-shot execution",
    );
  }
  return execution;
}

function bridgeWorkspaceCwd(
  input: CreateAgentEnvironmentInput,
): string | undefined {
  const workspace = input.workspace === undefined
    ? undefined
    : WorkspaceRequestSchema.parse(input.workspace);
  return workspaceCwdPathForBase(workspace?.cwd, "host", "CLI Bridge");
}

export interface CliBridgeSseFrame {
  readonly data: string;
  readonly id?: string;
  readonly event?: string;
}

export async function* parseSse(
  body: AsyncIterable<Uint8Array>,
): AsyncIterable<CliBridgeSseFrame> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const value of body) {
    buffer += decoder.decode(value, { stream: true });
    let boundary = findFrameBoundary(buffer);
    while (boundary) {
      const frame = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary.length);
      const data = dataFromFrame(frame);
      if (data) yield data;
      boundary = findFrameBoundary(buffer);
    }
  }
  buffer += decoder.decode();
  if (buffer) {
    const data = dataFromFrame(buffer);
    if (data) yield data;
  }
}

function findFrameBoundary(value: string): { index: number; length: number } | undefined {
  const lf = value.indexOf("\n\n");
  const crlf = value.indexOf("\r\n\r\n");
  if (lf === -1 && crlf === -1) return undefined;
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { index: crlf, length: 4 };
  return { index: lf, length: 2 };
}

function dataFromFrame(frame: string): CliBridgeSseFrame | undefined {
  const lines = frame.split(/\r?\n/);
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart())
    .join("\n");
  if (!data) return undefined;
  const id = lines.find((line) => line.startsWith("id:"))?.slice("id:".length).trim();
  const event = lines
    .find((line) => line.startsWith("event:"))
    ?.slice("event:".length)
    .trim();
  return { data, ...(id ? { id } : {}), ...(event ? { event } : {}) };
}

export function toolCallsFromDelta(
  value: unknown,
): Array<{ id?: string; index: number; name?: string; arguments?: string }> {
  if (!value || typeof value !== "object") return [];
  const calls = (value as Record<string, unknown>).tool_calls;
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((call, position) => {
    if (!call || typeof call !== "object") return [];
    const record = call as Record<string, unknown>;
    const fn = providerUsageFromOpenAi(record.function);
    const name = typeof fn?.name === "string" ? fn.name : undefined;
    const args = typeof fn?.arguments === "string" ? fn.arguments : undefined;
    const index = nonNegativeSafeInteger(record.index) ?? position;
    const id = typeof record.id === "string" ? record.id : undefined;
    return [{ ...(id ? { id } : {}), index, ...(name ? { name } : {}), ...(args === undefined ? {} : { arguments: args }) }];
  });
}

export function toolResultsFromDelta(value: unknown): Array<{
  id: string;
  name: string;
  status: "completed" | "error";
  output?: string;
  error?: string;
  exitCode?: number;
}> {
  const results = providerUsageFromOpenAi(value)?.tool_results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((entry) => {
    const result = providerUsageFromOpenAi(entry);
    if (!result) return [];
    const { id, name, status, output, error, exit_code: exitCode } = result;
    if (typeof id !== "string" || !id || typeof name !== "string" || !name ||
      (status !== "completed" && status !== "error")) return [];
    return [{ id, name, status,
      ...(typeof output === "string" ? { output } : {}),
      ...(typeof error === "string" ? { error } : {}),
      ...(typeof exitCode === "number" && Number.isSafeInteger(exitCode) ? { exitCode } : {}),
    }];
  });
}

export function safeJson(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function usageFromOpenAi(value: unknown): TokenUsage | undefined {
  const record = providerUsageFromOpenAi(value);
  if (!record) return undefined;
  const inputTokens = nonNegativeSafeInteger(record.prompt_tokens) ?? nonNegativeSafeInteger(record.input_tokens);
  const outputTokens = nonNegativeSafeInteger(record.completion_tokens) ?? nonNegativeSafeInteger(record.output_tokens);
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const usage: TokenUsage = { inputTokens, outputTokens };
  // The Bridge estimates counters for a runner that reported none. They are no measurement.
  if (record.estimated === true) usage.tokensKnown = false;
  for (const [key, wireKey] of [
    ["totalTokens", "total_tokens"], ["cacheReadInputTokens", "cache_read_input_tokens"],
    ["cacheCreationInputTokens", "cache_write_input_tokens"], ["reasoningTokens", "reasoning_tokens"],
  ] as const) {
    const count = nonNegativeSafeInteger(record[wireKey]) ??
      (key === "cacheCreationInputTokens" ? nonNegativeSafeInteger(record.cache_creation_input_tokens) : undefined);
    if (count !== undefined) usage[key] = count;
  }
  const cost = finiteNonNegativeNumber(record.cost);
  if (cost !== undefined) {
    usage.cost = cost;
  } else {
    // The Bridge sends a price it worked out from token rates beside `cost_known: false`. It is
    // carried under its own name and status, and never becomes `cost`: nobody was billed it.
    const estimate = record.cost_known === true ? undefined : finiteNonNegativeNumber(record.estimated_cost);
    if (estimate !== undefined) {
      usage.estimatedCost = estimate;
      usage.costStatus = "estimated";
    }
  }
  return usage;
}

export function providerUsageFromOpenAi(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function modelRequestsFromOpenAi(value: unknown): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  return modelRequestCount((value as Record<string, unknown>).model_requests);
}

/** Compatibility model and explicit provider observations have different authority. */
export function responseIdentityFromOpenAi(value: unknown): {
  model?: string; system_fingerprint?: string; provider_models?: string[]; provider_model?: string;
} | undefined {
  const record = providerUsageFromOpenAi(value);
  if (!record) return undefined;
  if (record.provider_model !== undefined && nonEmptyString(record.provider_model) === undefined) {
    throw new Error("cli-bridge returned an invalid provider model observation");
  }
  const models = record.provider_models;
  if (models !== undefined && (!Array.isArray(models) || models.length > CONTRACT_MAX_ARRAY_LENGTH ||
    models.some(model => nonEmptyString(model) === undefined))) {
    throw new Error("cli-bridge returned invalid provider model observations");
  }
  const observations = [...new Set([
    ...(models as string[] | undefined ?? []),
    ...(nonEmptyString(record.provider_model) ? [record.provider_model as string] : []),
  ])];
  if (observations.length > CONTRACT_MAX_ARRAY_LENGTH) throw new Error("cli-bridge provider model observations exceed contract bounds");
  return {
    ...(nonEmptyString(record.model) ? { model: record.model as string } : {}),
    ...(nonEmptyString(record.system_fingerprint) ? { system_fingerprint: record.system_fingerprint as string } : {}),
    ...(observations.length ? { provider_models: observations } : {}),
    ...(observations.length === 1 ? { provider_model: observations[0] } : {}),
  };
}

export function modelRequestCount(value: unknown): number | undefined {
  return nonNegativeSafeInteger(value);
}

function nonNegativeSafeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export function finiteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function cliBridgeRunId(
  environmentId: string,
  turn: AgentTurnInput,
  turnId: string,
): string {
  if (turnId.length === 0) {
    throw new Error("cli-bridge turn id must be non-empty");
  }
  if (turn.executionId !== undefined && turn.executionId.length === 0) {
    throw new Error("cli-bridge execution id must be non-empty");
  }
  if (turn.executionId !== undefined && isCliBridgeRunId(turn.executionId)) {
    return turn.executionId;
  }
  const executionId = turn.executionId ?? turnId;
  const digest = createHash("sha256")
    .update(environmentId)
    .update("\0")
    .update(turn.sessionId ?? "")
    .update("\0")
    .update(executionId)
    .digest("hex");
  return `agent-${digest}`;
}

export function assertCliBridgeRunId(value: string): string {
  if (!isCliBridgeRunId(value)) {
    throw new Error(
      "cli-bridge run id must be 1-128 URL-safe characters",
    );
  }
  return value;
}

function isCliBridgeRunId(value: string): boolean {
  return value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value);
}

export function runSnapshot(value: string): CliBridgeRunSnapshot {
  const parsed = safeJson(value);
  if (!parsed) throw new Error("cli-bridge run status returned invalid JSON");
  const id = parsed.id;
  const requestDigest = parsed.requestDigest === undefined
    ? undefined
    : AgentExactRunControlRefSchema.shape.requestDigest.safeParse(parsed.requestDigest);
  const status = parsed.status;
  const terminal = parsed.terminal;
  const controlRef = AgentExactRunControlRefSchema.safeParse({
    runId: id,
    provider: parsed.provider,
    environmentId: parsed.environmentId,
    sessionId: parsed.sessionId,
    executionId: parsed.executionId,
    requestDigest: requestDigest?.success ? requestDigest.data : undefined,
  });
  if (
    typeof id !== "string" ||
    (requestDigest !== undefined && !requestDigest.success) ||
    !["running", "done", "error", "cancelled", "unknown"].includes(String(status)) ||
    typeof terminal !== "boolean" ||
    (status === "running" && terminal)
  ) {
    throw new Error("cli-bridge run status returned an invalid snapshot");
  }
  return {
    id,
    ...(requestDigest?.success ? { requestDigest: requestDigest.data } : {}),
    ...(controlRef.success ? { controlRef: controlRef.data } : {}),
    status: status as CliBridgeRunSnapshot["status"],
    terminal,
  };
}
