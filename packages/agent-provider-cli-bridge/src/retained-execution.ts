import {
  AgentTurnResultSchema,
  CONTRACT_MAX_ARRAY_LENGTH,
  type StreamEvent,
  type TokenUsage,
  tokenUsageCostStatus,
} from "@tangle-network/agent-interface";
import type {
  AgentEnvironmentEvent,
  AgentSessionRef,
  AgentTurnResult,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import {
  cancelCliBridgeRun,
  captureCliBridgeRunIdentity,
  cliBridgeCancellationSignal,
  detachCliBridgeReader,
  getCliBridgeRun,
} from "./retained-control.js";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import {
  bindCliBridgeRun,
  bindCliBridgeSession,
  exactControlRefForRun,
  forgetEndedCliBridgeRun,
  restoreCliBridgeRun,
  restoreCliBridgeSession,
  type CliBridgeRun,
  type CliBridgeRunSnapshot,
  type CliBridgeSessionState,
  type PreparedCliBridgeRun,
} from "./retained-run-state.js";
import {
  CliBridgeRequestRejectedError,
  openCliBridgeStream,
  streamCliBridgeTurn,
} from "./retained-stream.js";
import {
  beginCliBridgeNativeTurn,
  type CliBridgeNativeSessionCache,
} from "./retained-native.js";
import type { CliBridgeTransport } from "./transport.js";
import {
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import { modelRequestCount, providerUsageFromOpenAi, responseIdentityFromOpenAi, usageFromOpenAi } from "./wire.js";
import { lookupCliBridgeContext } from "./context-transfer.js";

export const MAX_CLI_BRIDGE_RESULT_EVENTS = 1_024;

export async function* streamTrackedCliBridgeTurn(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  providerName: string,
  prepared: PreparedCliBridgeRun,
  transport: CliBridgeTransport,
  runs: Map<string, CliBridgeRun>,
  sessions: Map<string, CliBridgeSessionState>,
  readers: Set<AbortController>,
  nativeSessions: CliBridgeNativeSessionCache,
  useNativeRetainedTransport: boolean,
): AsyncIterable<AgentEnvironmentEvent> {
  const originalTurn = prepared.turn;
  if (originalTurn.detach) {
    throw new Error("cli-bridge provider does not support detached turns");
  }
  const controller = new AbortController();
  const signals = [
    originalTurn.signal,
    environmentInput.signal,
    controller.signal,
  ].filter((signal): signal is AbortSignal => signal !== undefined);
  const signal = signals.length > 0 ? AbortSignal.any(signals) : undefined;
  const turn = {
    ...originalTurn,
    ...(signal ? { signal } : {}),
  };
  const run = prepared.run;
  const previousRun = bindCliBridgeRun(run, runs);
  const previousSessionRun = bindCliBridgeSession(run, sessions);
  run.readers.add(controller);
  readers.add(controller);

  let drained = false;
  let threw = false;
  let admitted = false;
  let admissionValidated = false;
  try {
    await confirmCliBridgeContextTransfer(options, originalTurn, run, signal);
    if (useNativeRetainedTransport) {
      await beginCliBridgeNativeTurn(
        options,
        providerName,
        environmentInput,
        turn,
        run,
        transport,
        nativeSessions,
        signal,
        () => {
          admitted = true;
        },
      );
      admissionValidated = true;
      for await (const event of streamCliBridgeTurn(
        options,
        turn,
        undefined,
        transport,
        run.id,
        originalTurn.lastEventId,
        signal,
        (response) => captureCliBridgeRunIdentity(response, run, false),
        () => getCliBridgeRun(options, transport, run, 30_000, signal),
        (event) => assertCanonicalEventBinding(event.normalized, run, providerName),
      )) {
        yield event;
      }
    } else {
      for await (const event of streamCliBridgeTurn(
        options,
        turn,
        run.requestBody,
        transport,
        run.id,
        originalTurn.lastEventId,
        signal,
        (response) => {
          admitted = true;
          captureCliBridgeRunIdentity(response, run, true);
          admissionValidated = response.body !== null;
        },
        () => getCliBridgeRun(options, transport, run, 30_000, signal),
      )) {
        noteUnprovenEnd(run, event);
        yield event;
      }
    }
    drained = true;
    forgetEndedCliBridgeRun(run, runs);
  } catch (error) {
    threw = true;
    if (error instanceof CliBridgeRequestRejectedError && !admitted) {
      restoreCliBridgeRun(run, previousRun, runs);
      restoreCliBridgeSession(run, previousSessionRun, sessions);
      throw error;
    }
    let snapshot: CliBridgeRunSnapshot | null | undefined;
    try {
      snapshot = await getCliBridgeRun(
        options,
        transport,
        run,
        undefined,
        cliBridgeCancellationSignal(options),
      );
    } catch {
      snapshot = undefined;
    }
    if (snapshot?.terminal) {
      forgetEndedCliBridgeRun(run, runs);
    } else if (
      (admitted && !admissionValidated) ||
      originalTurn.signal?.aborted ||
      environmentInput.signal?.aborted
    ) {
      try {
        const cancellation = await cancelCliBridgeRun(options, transport, run);
        if (cancellation.requestDigest !== undefined) {
          run.requestDigest = cancellation.requestDigest;
        }
        if (runs.get(run.id) === run) runs.delete(run.id);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          `cli-bridge stream "${run.id}" failed and exact cancellation was not confirmed`,
        );
      }
    }
    throw error;
  } finally {
    if (!drained && !threw && runs.get(run.id) === run) {
      await cancelCliBridgeRun(options, transport, run);
      runs.delete(run.id);
    }
    run.readers.delete(controller);
    readers.delete(controller);
  }
}

export async function dispatchCliBridgeTurn(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  prepared: PreparedCliBridgeRun,
  transport: CliBridgeTransport,
  providerName: string,
  runs: Map<string, CliBridgeRun>,
  sessions: Map<string, CliBridgeSessionState>,
  nativeSessions: CliBridgeNativeSessionCache,
  useNativeRetainedTransport: boolean,
): Promise<AgentSessionRef> {
  const run = prepared.run;
  const previousRun = bindCliBridgeRun(run, runs);
  const previousSessionRun = bindCliBridgeSession(run, sessions);
  const signals = [
    prepared.turn.signal,
    environmentInput.signal,
  ].filter((signal): signal is AbortSignal => signal !== undefined);
  const signal = signals.length > 0 ? AbortSignal.any(signals) : undefined;
  let accepted = false;
  let responseBody: AsyncIterable<Uint8Array> | undefined;
  try {
    await confirmCliBridgeContextTransfer(options, prepared.turn, run, signal);
    if (useNativeRetainedTransport) {
      await beginCliBridgeNativeTurn(
        options,
        providerName,
        environmentInput,
        prepared.turn,
        run,
        transport,
        nativeSessions,
        signal,
        () => {
          accepted = true;
        },
      );
    } else {
      const response = await openCliBridgeStream([
        options, { ...prepared.turn, sessionId: run.sessionId }, run.requestBody, transport, run.id, undefined, signal,
      ]);
      accepted = true;
      if (!response.body) throw new Error("cli-bridge response body is empty");
      responseBody = response.body;
      captureCliBridgeRunIdentity(response, run, true);
    }
    const controlRef = exactControlRefForRun(run, providerName);
    run.controlRef = controlRef;
    if (responseBody) {
      await detachCliBridgeReader(responseBody);
      responseBody = undefined;
    }
    return {
      id: run.sessionId!,
      provider: providerName,
      controlRef,
      ...(run.contextTransferReceipt === undefined
        ? {}
        : { contextTransferReceipt: run.contextTransferReceipt }),
      metadata: {
        runId: run.id,
        requestDigest: run.requestDigest,
      },
    };
  } catch (error) {
    let failure = error;
    if (responseBody) {
      try {
        await detachCliBridgeReader(responseBody);
      } catch (detachError) {
        failure = new AggregateError(
          [failure, detachError],
          `cli-bridge dispatch "${run.id}" failed and its reader did not detach`,
        );
      }
    }
    if (failure instanceof CliBridgeRequestRejectedError) {
      restoreCliBridgeRun(run, previousRun, runs);
      restoreCliBridgeSession(run, previousSessionRun, sessions);
      throw failure;
    }
    if (accepted || signal?.aborted) {
      try {
        await cancelCliBridgeRun(options, transport, run);
        if (runs.get(run.id) === run) runs.delete(run.id);
      } catch (cancellationError) {
        throw new AggregateError(
          [failure, cancellationError],
          `cli-bridge dispatch "${run.id}" failed and cancellation was not confirmed`,
        );
      }
    } else {
      restoreCliBridgeRun(run, previousRun, runs);
    }
    restoreCliBridgeSession(run, previousSessionRun, sessions);
    throw failure;
  }
}

async function confirmCliBridgeContextTransfer(
  options: CliBridgeProviderOptions,
  turn: import("@tangle-network/agent-interface/environment-provider").AgentTurnInput,
  run: CliBridgeRun,
  signal?: AbortSignal,
): Promise<void> {
  if (turn.contextTransfer === undefined) return;
  const transfer = await lookupCliBridgeContext(options, turn.contextTransfer, signal);
  if (
    transfer === undefined ||
    (transfer.status !== "accepted" && transfer.status !== "replayed")
  ) {
    throw new CliBridgeRequestRejectedError(409, "cli-bridge did not confirm admitted portable context");
  }
  if (transfer.environmentId !== run.environmentId || transfer.sessionId !== run.sessionId ||
      transfer.runId !== run.id || transfer.executionId !== run.executionId) {
    throw new CliBridgeRequestRejectedError(409, "cli-bridge portable context belongs to another environment or run");
  }
  run.contextTransferReceipt = transfer;
}

export async function* streamCliBridgeSessionEvents(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  providerName: string,
  run: CliBridgeRun,
  transport: CliBridgeTransport,
  runs: Map<string, CliBridgeRun>,
  readers: Set<AbortController>,
  eventOptions?: { since?: string; executionId?: string; signal?: AbortSignal },
): AsyncIterable<AgentEnvironmentEvent> {
  if (
    eventOptions?.executionId !== undefined &&
    eventOptions.executionId !== run.executionId
  ) {
    throw new Error("cli-bridge event request targets another retained execution");
  }
  const controller = new AbortController();
  const signals = [
    eventOptions?.signal,
    environmentInput.signal,
    controller.signal,
  ].filter((signal): signal is AbortSignal => signal !== undefined);
  const signal = signals.length > 0 ? AbortSignal.any(signals) : undefined;
  run.readers.add(controller);
  readers.add(controller);
  let drained = false;
  try {
    for await (const event of streamCliBridgeTurn(
      options,
      {
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        executionId: run.executionId,
        turnId: run.turnId,
      },
      undefined,
      transport,
      run.id,
      eventOptions?.since ?? "0",
      signal,
      (response) => captureCliBridgeRunIdentity(response, run, false),
      () => getCliBridgeRun(options, transport, run, 30_000, signal),
      (event) => assertCanonicalEventBinding(event.normalized, run, providerName),
    )) {
      noteUnprovenEnd(run, event);
      yield event;
    }
    drained = true;
    forgetEndedCliBridgeRun(run, runs);
  } finally {
    if (!drained) {
      controller.abort(
        new DOMException("cli-bridge session event reader detached", "AbortError"),
      );
    }
    run.readers.delete(controller);
    readers.delete(controller);
  }
}

/** A stream can say "cancelled" before the Bridge knows whether the agent stopped. Only the run's status tells. */
function noteUnprovenEnd(run: CliBridgeRun, event: AgentEnvironmentEvent): void {
  if (event.normalized?.type === "status" && event.normalized.status === "cancelled") run.endUnproven ??= true;
}

function assertCanonicalEventBinding(
  event: StreamEvent | undefined,
  run: CliBridgeRun,
  providerName: string,
): void {
  if (event?.type !== "interaction") return;
  const binding = event.request.binding;
  if (
    binding.runId !== run.id ||
    binding.provider !== providerName ||
    binding.environmentId !== run.environmentId ||
    binding.sessionId !== run.sessionId ||
    binding.executionId !== run.executionId ||
    binding.interactionId !== event.request.id
  ) {
    throw new Error("cli-bridge interaction event does not bind to the retained run");
  }
}

/**
 * Why the Bridge says a run failed: the detail of its terminal `status: failed` event.
 *
 * A retained session's failure ends the stream cleanly, with no error frame, so the result was
 * `cli-bridge run ended error` and the cause stayed in the Bridge's store. On 2026-12-14 a boxed
 * OpenCode lane failed in 12 s with `socket hang up` there, and its caller could only say that no
 * cause was recorded.
 */
function failedStatusCause(status: AgentEnvironmentEvent["data"] | undefined): string | undefined {
  const detail = status?.detail ?? status?.error;
  return typeof detail === "string" && detail.trim().length > 0
    ? `cli-bridge: ${detail.trim()}`
    : undefined;
}

export async function collectCliBridgeTurnResult(
  source: AsyncIterable<AgentEnvironmentEvent>,
  run: CliBridgeRun,
  options: CliBridgeProviderOptions,
  transport: CliBridgeTransport,
  signal?: AbortSignal,
): Promise<AgentTurnResult> {
  const events: AgentEnvironmentEvent[] = [];
  let eventCount = 0;
  let text = "";
  let usage: TokenUsage | undefined;
  let providerUsage: Record<string, unknown> | undefined;
  let providerTokensSeen = false;
  const providerModels = new Set<string>();
  let observedModelRequests = 0;
  let modelRequestsKnown = false;
  let terminalModelRequests: number | undefined;
  let servedModel: string | undefined;
  let systemFingerprint: string | undefined;
  let streamError: unknown;
  let failedStatus: AgentEnvironmentEvent["data"] | undefined;
  try {
    for await (const event of source) {
      if (eventCount < MAX_CLI_BRIDGE_RESULT_EVENTS) events.push(event);
      else events[eventCount % MAX_CLI_BRIDGE_RESULT_EVENTS] = event;
      eventCount += 1;
      if (event.type === "status" && event.data.status === "failed") failedStatus = event.data;
      const finalText = event.data.finalText;
      if (typeof finalText === "string") {
        text = finalText;
      } else {
        const delta = visibleTextDelta(event);
        if (delta !== undefined) text += delta;
      }
      const observedUsage = providerUsageFromOpenAi(providerUsageFromOpenAi(event.providerEvent)?.usage);
      const rawUsage = observedUsage ??
        (event.usage ? { prompt_tokens: event.usage.inputTokens, completion_tokens: event.usage.outputTokens } : undefined);
      if (rawUsage) {
        providerUsage = foldProviderUsage(providerUsage, rawUsage, event.usageMode, providerTokensSeen);
        providerTokensSeen = event.usageMode === "cumulative"
          ? hasTokenReceipt(rawUsage) : providerTokensSeen || hasTokenReceipt(rawUsage);
      }
      usage = observedUsage ? usageFromOpenAi(providerUsage) : addTokenUsage(usage, event.usage, event.usageMode);
      for (const model of responseIdentityFromOpenAi(event.data)?.provider_models ?? []) {
        providerModels.add(model);
        if (providerModels.size > CONTRACT_MAX_ARRAY_LENGTH) throw new Error("cli-bridge provider model observations exceed contract bounds");
      }
      const eventModel = event.data.model;
      const eventFingerprint = event.data.system_fingerprint;
      if (typeof eventModel === "string" && eventModel.length > 0) servedModel = eventModel;
      if (typeof eventFingerprint === "string" && eventFingerprint.length > 0) {
        systemFingerprint = eventFingerprint;
      }
      const modelRequests = modelRequestCount(event.data.modelRequests);
      if (modelRequests !== undefined) {
        if (event.type === "result") {
          terminalModelRequests = modelRequests;
        } else if (event.type === "usage") {
          observedModelRequests += modelRequests;
          modelRequestsKnown = true;
        }
      }
    }
  } catch (error) {
    streamError = error;
  }

  // The stream can report a provider failure before the same run's terminal commit.
  // Surface events immediately and use the Bridge's bounded wait on the result read.
  const snapshot = await getCliBridgeRun(options, transport, run, failedStatus ? 30_000 : undefined, signal);
  if (!snapshot) {
    if (streamError) throw streamError;
    throw new Error(`cli-bridge lost run "${run.id}" before reading its result`);
  }
  if (!snapshot.terminal) {
    if (streamError) throw streamError;
    throw new Error(`cli-bridge run "${run.id}" has no terminal result`);
  }
  const success = snapshot.status === "done" && streamError === undefined;
  let failure: AgentTurnResult["failure"];
  if (snapshot.status === "error" && failedStatus) {
    const { statusCode, errorCode, resetAt } = failedStatus;
    if (statusCode === 429 || errorCode === "upstream_unavailable") {
      failure = {
        kind: "capacity",
        code: errorCode === "upstream_unavailable" || errorCode === "provider_quota_exhausted"
          ? errorCode : "provider_rate_limit",
        ...(typeof resetAt === "string" ? { resetAt } : {}),
      };
    }
  }
  const resultEvents = eventCount <= MAX_CLI_BRIDGE_RESULT_EVENTS
    ? events
    : [
        ...events.slice(eventCount % MAX_CLI_BRIDGE_RESULT_EVENTS),
        ...events.slice(0, eventCount % MAX_CLI_BRIDGE_RESULT_EVENTS),
      ];
  return AgentTurnResultSchema.parse({
    text,
    success,
    ...(failure ? { failure } : {}),
    ...(!success
      ? {
          error: streamError instanceof Error
            ? streamError.message
            : failedStatusCause(failedStatus) ?? `cli-bridge run ended ${snapshot.status}`,
        }
      : {}),
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    ...(run.contextTransferReceipt === undefined
      ? {}
      : { contextTransferReceipt: run.contextTransferReceipt }),
    ...(usage ? { usage } : {}),
    metadata: {
      runId: run.id,
      executionId: run.executionId,
      status: snapshot.status,
      ...(run.requestDigest ? { requestDigest: run.requestDigest } : {}),
      ...(terminalModelRequests !== undefined
        ? { modelRequests: terminalModelRequests }
        : modelRequestsKnown
          ? { modelRequests: observedModelRequests }
          : {}),
      ...(servedModel === undefined ? {} : { model: servedModel }),
      ...(providerModels.size ? { provider_models: [...providerModels] } : {}),
      ...(success && providerModels.size === 1 ? { provider_model: [...providerModels][0] } : {}),
      ...(providerUsage === undefined ? {} : { provider_usage: providerUsage }),
      ...(systemFingerprint === undefined ? {} : { system_fingerprint: systemFingerprint }),
    },
    events: resultEvents,
  });
}

/** Keep reasoning and tool updates out of the assistant's visible result text. */
export function visibleTextDelta(event: AgentEnvironmentEvent): string | undefined {
  if (event.normalized?.type === "message.part.updated") {
    if (
      event.normalized.part.type === "text" &&
      typeof event.normalized.delta === "string"
    ) {
      return event.normalized.delta;
    }
    return undefined;
  }
  const part = event.data.part;
  if (typeof part === "object" && part !== null && !Array.isArray(part)) {
    return "type" in part &&
      part.type === "text" &&
      typeof event.data.delta === "string"
      ? event.data.delta
      : undefined;
  }
  return typeof event.data.delta === "string" ? event.data.delta : undefined;
}

/** Respect cumulative receipts and keep missing optional classes unknown. */
export function addTokenUsage(
  current: TokenUsage | undefined,
  next: TokenUsage | undefined,
  mode?: "delta" | "cumulative",
): TokenUsage | undefined {
  if (mode === "cumulative") return next ? { ...next } : undefined;
  if (!next) return current;
  if (!current) return { ...next };
  const sum = Object.fromEntries(Object.entries(next).flatMap(([key, count]) => {
    if (key === "tokensKnown" || key === "cost" || key === "estimatedCost" || typeof count !== "number") return [];
    const prior = current[key as Exclude<keyof TokenUsage, "tokensKnown" | "costStatus">];
    return prior === undefined ? [] : [[key, prior + count]];
  })) as unknown as TokenUsage;
  // Billed amounts add up to a billed amount. One estimate among the parts makes the total an
  // estimate, and a part with neither leaves the total unknown: no amount and no status.
  const statuses = [tokenUsageCostStatus(current), tokenUsageCostStatus(next)];
  const amount = (current.cost ?? current.estimatedCost ?? 0) + (next.cost ?? next.estimatedCost ?? 0);
  if (statuses.every((status) => status === "known")) {
    sum.cost = amount;
  } else if (!statuses.includes("unknown")) {
    sum.estimatedCost = amount;
    sum.costStatus = "estimated";
  }
  // A sum with an unmeasured part is not a measurement.
  return current.tokensKnown === false || next.tokensKnown === false
    ? { ...sum, tokensKnown: false }
    : sum;
}

const TOKEN_FIELDS = ["prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "total_tokens",
  "fresh_input_tokens", "cache_read_input_tokens", "cache_write_input_tokens", "cache_creation_input_tokens", "reasoning_tokens"];
const hasTokenReceipt = (usage: Record<string, unknown>): boolean =>
  TOKEN_FIELDS.some(key => key in usage) || "estimated" in usage;

/** Coverage lives outside the bounded event ring: a later delta cannot fill an earlier omission. */
function foldProviderUsage(
  current: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
  mode: AgentEnvironmentEvent["usageMode"],
  hasPriorTokens: boolean,
): Record<string, unknown> {
  if (!current || mode === "cumulative") return { ...next };
  const folded = { ...current, ...next };
  if (hasTokenReceipt(next)) {
    for (const key of [...TOKEN_FIELDS, "model_requests"]) {
      const value = next[key], prior = current[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 &&
        (!hasPriorTokens || (typeof prior === "number" && Number.isSafeInteger(prior) && prior >= 0))) {
        const count = value + (hasPriorTokens ? prior as number : 0);
        if (Number.isSafeInteger(count)) { folded[key] = count; continue; }
      }
      delete folded[key];
    }
    const estimated = current.estimated === true || next.estimated === true ? true :
      next.estimated === false && (!hasPriorTokens || current.estimated === false) ? false : undefined;
    if (estimated === undefined) delete folded.estimated;
    else folded.estimated = estimated;
  }
  if (next.cost_scope !== "total") {
    const cost = current.cost, delta = next.cost;
    if (current.cost_known === true && next.cost_known === true && typeof cost === "number" && typeof delta === "number") {
      folded.cost = cost + delta;
    } else { delete folded.cost; folded.cost_known = false; }
    // An estimate adds up the same way, and a part without one leaves the total without one.
    const estimate = current.estimated_cost, deltaEstimate = next.estimated_cost;
    if (typeof estimate === "number" && typeof deltaEstimate === "number") folded.estimated_cost = estimate + deltaEstimate;
    else delete folded.estimated_cost;
  }
  return folded;
}
