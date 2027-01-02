import type {
  MessagePartUpdatedEvent,
  TextPart,
  TokenUsage,
} from "@tangle-network/agent-interface";
import type {
  AgentEnvironmentEvent,
  AgentTurnInput,
} from "@tangle-network/agent-interface/environment-provider";
import {
  retainedEventsWithIdentity,
  retainedReplayRequest,
} from "./retained-event-cursor.js";
import {
  isTerminalCanonicalEvent,
  retainedCanonicalEvent,
} from "./retained-canonical-event.js";
import { CliBridgeRunEndUnprovenError, detachCliBridgeReader } from "./retained-control.js";
import { createRetainedToolParts } from "./retained-tool-parts.js";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import type { CliBridgeRunSnapshot } from "./retained-run-state.js";
import type { CliBridgeResponse, CliBridgeTransport } from "./transport.js";
import {
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  MAX_CLI_BRIDGE_RESULT_RESPONSE_BYTES,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import {
  modelRequestsFromOpenAi,
  parseSse,
  providerUsageFromOpenAi,
  responseIdentityFromOpenAi,
  safeJson,
  toolCallsFromDelta,
  toolResultsFromDelta,
  usageFromOpenAi,
} from "./wire.js";
import { lacksTokenMeasurement } from "./usage-total.js";

function subscriptionRemediation(error: Record<string, unknown>) {
  const { cause, fix, harness, provider } = error;
  return typeof cause === "string" && typeof fix === "string" && typeof harness === "string" &&
    (provider === null || typeof provider === "string") ? { cause, fix, harness, provider } : undefined;
}

export class CliBridgeRequestRejectedError extends Error {
  declare readonly errorCode?: "subscription_required";
  declare readonly providerDispatch?: "not_started";
  declare readonly remediation?: ReturnType<typeof subscriptionRemediation>;

  constructor(readonly status: number, detail: string) {
    super(`cli-bridge ${status}: ${detail}`);
    this.name = "CliBridgeRequestRejectedError";
    // A retained session may be refused before an event stream exists.
    if (status !== 403) return;
    const body = safeJson(detail)?.error;
    if (!body || typeof body !== "object") return;
    const error = body as Record<string, unknown>;
    if (error.status !== status || error.type !== "subscription_required" ||
        error.provider_dispatch !== "not_started") return;
    this.errorCode = error.type;
    this.providerDispatch = error.provider_dispatch;
    this.remediation = subscriptionRemediation(error);
  }
}

class CliBridgeRunCancelledError extends Error {
  constructor(readonly detail: string) {
    super(`cli-bridge run cancelled: ${detail}`);
    this.name = "CliBridgeRunCancelledError";
  }
}

export async function* streamCliBridgeTurn(
  options: CliBridgeProviderOptions,
  turn: AgentTurnInput,
  requestBody: string | undefined,
  transport: CliBridgeTransport,
  runId: string,
  lastEventId?: string,
  signal?: AbortSignal,
  onResponse?: (response: CliBridgeResponse) => void,
  readAuthoritativeRun?: () => Promise<CliBridgeRunSnapshot | null>,
  validateCanonicalEvent?: (event: AgentEnvironmentEvent) => void,
): AsyncIterable<AgentEnvironmentEvent> {
  const replay = retainedReplayRequest(lastEventId);
  const response = await openCliBridgeStream(
    [options, turn, requestBody, transport, runId, lastEventId, signal, onResponse],
  );
  if (!response.body) throw new Error("cli-bridge response body is empty");

  let text = "";
  const sessionId = turn.sessionId ?? runId;
  // A reader reconstructed from the exact run has no original turn ID.
  // Use the same durable identity for synthesized parts on both reads.
  const messageId = runId;
  const toolParts = createRetainedToolParts(sessionId, messageId);
  let completed = false;
  let observedModelRequests = 0;
  let modelRequestsKnown = false;
  let servedModel: string | undefined;
  let systemFingerprint: string | undefined;
  let textBoundaryPending = false;
  let sawProtocolEnd = false;
  let protocol: "unknown" | "openai" | "canonical" = "unknown";
  let canonicalTerminalStatus: "completed" | "failed" | "cancelled" | undefined;
  let canonicalTerminalEvent: AgentEnvironmentEvent | undefined;
  let terminalFrameSeen = false;
  let cancelledTerminalSeen = false;
  let terminalFrame:
    | {
      readonly id?: string;
      readonly events: AgentEnvironmentEvent[];
      readonly finishReason: string;
    }
    | undefined;
  for await (const frame of parseSse(response.body)) {
    if (frame.data === "[DONE]") {
      if (protocol === "canonical") {
        throw new Error("cli-bridge mixed canonical and OpenAI stream formats");
      }
      protocol = "openai";
      sawProtocolEnd = true;
      continue;
    }
    if (frame.event !== undefined) {
      if (protocol === "openai") {
        throw new Error("cli-bridge mixed canonical and OpenAI stream formats");
      }
      protocol = "canonical";
      if (canonicalTerminalStatus !== undefined) {
        throw new Error("cli-bridge emitted an event after canonical terminal status");
      }
      const event = retainedCanonicalEvent(frame, {
        runId,
        sessionId,
        ...(turn.executionId === undefined
          ? {}
          : { executionId: turn.executionId }),
      });
      if (!event) {
        throw new Error("cli-bridge emitted an empty canonical event");
      }
      validateCanonicalEvent?.(event);
      if (isTerminalCanonicalEvent(event)) {
        canonicalTerminalStatus = event.normalized.status;
        canonicalTerminalEvent = event;
      } else {
        yield event;
      }
      continue;
    }
    if (protocol === "canonical") {
      throw new Error("cli-bridge mixed canonical and OpenAI stream formats");
    }
    protocol = "openai";
    if (terminalFrameSeen) continue;
    const parsed = safeJson(frame.data);
    if (!parsed) continue;
    if (parsed.error && typeof parsed.error === "object") {
      const error = parsed.error as Record<string, unknown>;
      const message = typeof error.message === "string" ? error.message : "cli-bridge error";
      const cancelled = error.type === "run_cancelled";
      // The Bridge's machine code and HTTP status classify the failure; the message only describes it.
      const code = typeof error.type === "string" && error.type ? error.type : undefined;
      const status = typeof error.status === "number" && Number.isInteger(error.status) &&
        error.status >= 400 && error.status <= 599 ? error.status : undefined;
      const resetAt = typeof error.resetAt === "string" && Number.isFinite(Date.parse(error.resetAt))
        ? new Date(error.resetAt).toISOString() : undefined;
      // The subscription remedy comes from the Bridge's structured fields, never its message text.
      const remediation = subscriptionRemediation(error);
      yield* retainedEventsWithIdentity([{
        type: "status",
        data: {
          status: cancelled ? "cancelled" : "failed",
          error: message,
          ...(code === undefined ? {} : { errorCode: code }),
          ...(status === undefined ? {} : { statusCode: status }),
          ...(resetAt === undefined ? {} : { resetAt }),
          ...(remediation === undefined ? {} : { remediation }),
        },
        normalized: {
          type: "status",
          status: cancelled ? "cancelled" : "failed",
          detail: message,
        },
      }], frame.id, runId, sessionId, turn.executionId, replay.anchor);
      terminalFrameSeen = true;
      completed = cancelled;
      cancelledTerminalSeen = cancelled;
      if (!cancelled) throw new Error(`cli-bridge: ${message}`);
      continue;
    }
    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
    const delta = choice?.delta;
    const responseIdentity = responseIdentityFromOpenAi(parsed);
    if (responseIdentity?.model !== undefined) servedModel = responseIdentity.model;
    if (responseIdentity?.system_fingerprint !== undefined) {
      systemFingerprint = responseIdentity.system_fingerprint;
    }
    const identityData = {
      ...(responseIdentity?.provider_models ? { provider_models: responseIdentity.provider_models } : {}),
      ...(responseIdentity?.provider_model ? { provider_model: responseIdentity.provider_model } : {}),
      ...(servedModel === undefined ? {} : { model: servedModel }),
      ...(systemFingerprint === undefined ? {} : { system_fingerprint: systemFingerprint }),
    };
    const toolCallDeltas = toolCallsFromDelta(delta);
    const rawChunk = delta && typeof delta.content === "string" ? delta.content : "";
    const chunk =
      rawChunk &&
      textBoundaryPending &&
      toolCallDeltas.length === 0 &&
      text.length > 0 &&
      !/\s$/u.test(text) &&
      !/^\s/u.test(rawChunk)
        ? `\n\n${rawChunk}`
        : rawChunk;
    if (rawChunk && toolCallDeltas.length === 0) textBoundaryPending = false;
    const rawUsage = providerUsageFromOpenAi(parsed.usage);
    const nextUsage = usageFromOpenAi(rawUsage);
    const nextModelRequests = modelRequestsFromOpenAi(parsed.usage);
    const frameEvents: AgentEnvironmentEvent[] = [];
    if (rawUsage || nextModelRequests !== undefined) {
      if (nextModelRequests !== undefined) {
        observedModelRequests += nextModelRequests;
        modelRequestsKnown = true;
      }
      frameEvents.push({
        type: "usage",
        data: {
          ...identityData,
          ...(nextModelRequests === undefined ? {} : { modelRequests: nextModelRequests }),
          ...(lacksTokenMeasurement(rawUsage) ? { tokensKnown: false } : {}),
        },
        ...(nextUsage ? { usage: nextUsage } : {}),
        usageMode: "delta",
        providerEvent: { usage: rawUsage },
      });
    }
    if (chunk) {
      text += chunk;
      const part: TextPart = {
        id: `${messageId}:text`,
        sessionID: sessionId,
        messageID: messageId,
        type: "text",
        text,
      };
      const normalized: MessagePartUpdatedEvent = {
        type: "message.part.updated",
        part,
        delta: chunk,
      };
      frameEvents.push({
        type: "message.part.updated",
        data: { ...identityData, part, delta: chunk },
        normalized,
      });
    }
    frameEvents.push(...toolParts.calls(toolCallDeltas));
    if (toolCallDeltas.length > 0) textBoundaryPending = true;
    if (responseIdentity?.provider_models && !frameEvents.some(event => event.data.provider_models !== undefined)) {
      frameEvents.push({ type: "raw", data: identityData, providerEvent: parsed });
    }
    frameEvents.push(...toolParts.results(toolResultsFromDelta(delta)));
    if (choice?.finish_reason) {
      terminalFrameSeen = true;
      if (choice.finish_reason === "error") {
        frameEvents.push({
          type: "status",
          data: { status: "failed", error: "cli-bridge returned finish_reason=error" },
          normalized: {
            type: "status",
            status: "failed",
            detail: "cli-bridge returned finish_reason=error",
          },
        });
        yield* retainedEventsWithIdentity(
          frameEvents,
          frame.id,
          runId,
          sessionId,
          turn.executionId,
          replay.anchor,
        );
        throw new Error("cli-bridge returned finish_reason=error");
      }
      completed = true;
      terminalFrame = {
        ...(frame.id === undefined ? {} : { id: frame.id }),
        events: frameEvents,
        finishReason: choice.finish_reason,
      };
      continue;
    }
    yield* retainedEventsWithIdentity(
      frameEvents,
      frame.id,
      runId,
      sessionId,
      turn.executionId,
      replay.anchor,
    );
  }
  yield* finishCliBridgeStream(
    [options, turn, requestBody, transport, runId, lastEventId, signal, onResponse, readAuthoritativeRun],
    { protocol, canonicalTerminalStatus, canonicalTerminalEvent, sawProtocolEnd, completed,
      cancelledTerminalSeen, terminalFrame, text, modelRequestsKnown, observedModelRequests, servedModel, systemFingerprint },
    replay.anchor,
  );
}

/** Both dispatch and live readers use the same admission and bounded HTTP refusal. */
export async function openCliBridgeStream(
  [options, turn, requestBody, transport, runId, lastEventId, signal, onResponse]: Parameters<typeof streamCliBridgeTurn>,
): Promise<CliBridgeResponse> {
  const reconnect = requestBody === undefined;
  const replay = retainedReplayRequest(lastEventId);
  const response = await transport.fetch(
    reconnect
      ? `${trimSlash(options.baseUrl)}/v1/runs/${encodeURIComponent(runId)}/events`
      : `${trimSlash(options.baseUrl)}/v1/chat/completions`,
    {
      method: reconnect ? "GET" : "POST",
      headers: {
        ...requestHeaders(options),
        accept: "text/event-stream",
        ...(!reconnect && turn.sessionId ? { "x-session-id": turn.sessionId } : {}),
        ...(replay.serverCursor === undefined
          ? {}
          : { "last-event-id": replay.serverCursor }),
      },
      ...(requestBody === undefined ? {} : { body: requestBody }),
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    let detail = "request rejected";
    try {
      detail = await readBoundedCliBridgeResponse(
        response,
        MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
        signal,
      );
    } catch {
      // The HTTP status already proves this request was rejected.
    }
    throw new CliBridgeRequestRejectedError(response.status, detail);
  }
  try {
    onResponse?.(response);
  } catch (error) {
    if (response.body) {
      try {
        await detachCliBridgeReader(response.body);
      } catch (detachError) {
        throw new AggregateError(
          [error, detachError],
          `cli-bridge rejected response identity for run "${runId}" and could not detach its reader`,
        );
      }
    }
    throw error;
  }
  return response;
}

/** Confirm terminal authority before releasing the final frame and its cumulative receipt. */
async function* finishCliBridgeStream(
  [options, turn, requestBody, transport, runId, lastEventId, signal, onResponse, readAuthoritativeRun]: Parameters<typeof streamCliBridgeTurn>,
  { protocol, canonicalTerminalStatus, canonicalTerminalEvent, sawProtocolEnd, completed,
    cancelledTerminalSeen, terminalFrame, text, modelRequestsKnown, observedModelRequests, servedModel, systemFingerprint }: {
    protocol: "unknown" | "openai" | "canonical";
    canonicalTerminalStatus?: "completed" | "failed" | "cancelled";
    canonicalTerminalEvent?: AgentEnvironmentEvent;
    sawProtocolEnd: boolean; completed: boolean; cancelledTerminalSeen: boolean;
    terminalFrame?: { readonly id?: string; readonly events: AgentEnvironmentEvent[]; readonly finishReason: string };
    text: string; modelRequestsKnown: boolean; observedModelRequests: number;
    servedModel?: string; systemFingerprint?: string;
  },
  anchor: ReturnType<typeof retainedReplayRequest>["anchor"],
): AsyncIterable<AgentEnvironmentEvent> {
  const sessionId = turn.sessionId ?? runId;
  const reconnect = requestBody === undefined;
  if (protocol === "canonical") {
    if (canonicalTerminalStatus === undefined) {
      throw new Error("cli-bridge canonical stream ended without terminal status");
    }
    const snapshot = await terminalRunSnapshot(runId, readAuthoritativeRun);
    const expectedStatus = canonicalTerminalStatus === "completed"
      ? "done"
      : canonicalTerminalStatus === "failed"
        ? "error"
        : "cancelled";
    if (snapshot.status !== expectedStatus) {
      throw new Error(
        `cli-bridge canonical terminal status ${JSON.stringify(canonicalTerminalStatus)} contradicts retained run status ${JSON.stringify(snapshot.status)}`,
      );
    }
    if (!canonicalTerminalEvent) {
      throw new Error("cli-bridge canonical terminal event was not retained");
    }
    yield canonicalTerminalEvent;
    return;
  }
  if (
    !sawProtocolEnd &&
    reconnect &&
    lastEventId !== undefined &&
    protocol === "unknown"
  ) {
    await terminalRunSnapshot(runId, readAuthoritativeRun);
    return;
  }
  if (!sawProtocolEnd) {
    throw new Error("cli-bridge stream ended without the [DONE] protocol marker");
  }
  if (cancelledTerminalSeen) {
    // "cancelled" says what was asked, not that the agent stopped. A live turn's environment remembers
    // that by the event; a later reader has only the run's status.
    if (reconnect || lastEventId !== undefined) await terminalRunSnapshot(runId, readAuthoritativeRun);
    return;
  }
  if (!completed && lastEventId === undefined) {
    let snapshot: CliBridgeRunSnapshot;
    try {
      snapshot = await terminalRunSnapshot(runId, readAuthoritativeRun);
    } catch (error) {
      if (error instanceof CliBridgeRunEndUnprovenError) throw error;
      throw new Error("cli-bridge stream ended without a terminal result", {
        cause: error,
      });
    }
    if (snapshot.status === "cancelled") {
      const event = cancelledEvent(`cli-bridge run "${runId}" was cancelled`);
      yield {
        ...event,
        data: {
          ...event.data,
          runId,
          sessionId,
          ...(turn.executionId === undefined
            ? {}
            : { executionId: turn.executionId }),
        },
      };
      return;
    }
    throw new Error("cli-bridge stream ended without a terminal result");
  }
  if (!terminalFrame) {
    if (requestBody !== undefined && lastEventId !== undefined) {
      try {
        await readFullCliBridgeResult(
          options,
          requestBody,
          transport,
          signal,
          onResponse,
        );
      } catch (error) {
        if (!(error instanceof CliBridgeRunCancelledError)) throw error;
        await terminalRunSnapshot(runId, readAuthoritativeRun);
      }
    } else if (requestBody === undefined) {
      await terminalRunSnapshot(runId, readAuthoritativeRun);
    }
    return;
  }

  let terminalEvent: AgentEnvironmentEvent | undefined;
  let terminalFailure: Error | undefined;
  if (requestBody !== undefined) {
    let result: Awaited<ReturnType<typeof readFullCliBridgeResult>> | undefined;
    try {
      result = await readFullCliBridgeResult(
        options,
        requestBody,
        transport,
        signal,
        onResponse,
      );
    } catch (error) {
      if (!(error instanceof CliBridgeRunCancelledError)) throw error;
      // As above: only a later reader asks, a live turn's environment remembers by the event.
      if (lastEventId !== undefined) await terminalRunSnapshot(runId, readAuthoritativeRun);
      terminalEvent = cancelledEvent(error.detail);
    }
    if (result !== undefined) {
      const finalModelRequests = result.modelRequests ??
        (modelRequestsKnown ? observedModelRequests : undefined);
      terminalEvent = {
        type: "result",
        data: {
          finalText: lastEventId === undefined ? text : result.text,
          finishReason:
            lastEventId === undefined ? terminalFrame.finishReason : result.finishReason,
          status: "completed",
          ...result.identity,
          ...(result.system_fingerprint === undefined
            ? {}
            : { system_fingerprint: result.system_fingerprint }),
          ...(finalModelRequests === undefined
            ? {}
            : { modelRequests: finalModelRequests }),
          ...(lacksTokenMeasurement(result.providerUsage) ? { tokensKnown: false } : {}),
        },
        ...(result.usage ? { usage: result.usage } : {}),
        ...(result.providerUsage ? { usageMode: "cumulative" as const } : {}),
        ...(result.providerUsage ? { providerEvent: { usage: result.providerUsage } } : {}),
      };
    }
  } else {
    const snapshot = await terminalRunSnapshot(runId, readAuthoritativeRun);
    if (snapshot.status === "cancelled") {
      terminalEvent = cancelledEvent(`cli-bridge run "${runId}" was cancelled`);
    } else if (snapshot.status === "error") {
      const detail = `cli-bridge run "${runId}" ended with an error`;
      terminalEvent = failedEvent(detail);
      terminalFailure = new Error(detail);
    } else {
      terminalEvent = {
        type: "result",
        data: {
          finalText: text,
          finishReason: terminalFrame.finishReason,
          status: "completed",
          ...(servedModel === undefined ? {} : { model: servedModel }),
          ...(systemFingerprint === undefined
            ? {}
            : { system_fingerprint: systemFingerprint }),
          ...(modelRequestsKnown ? { modelRequests: observedModelRequests } : {}),
        },
      };
    }
  }
  if (!terminalEvent) {
    throw new Error("cli-bridge terminal state did not produce a terminal event");
  }
  terminalFrame.events.push(terminalEvent);
  yield* retainedEventsWithIdentity(
    terminalFrame.events,
    terminalFrame.id,
    runId,
    sessionId,
    turn.executionId,
    anchor,
  );
  if (terminalFailure) throw terminalFailure;
}

async function terminalRunSnapshot(
  runId: string,
  readAuthoritativeRun?: () => Promise<CliBridgeRunSnapshot | null>,
): Promise<CliBridgeRunSnapshot> {
  if (!readAuthoritativeRun) {
    throw new Error("cli-bridge retained stream omitted authoritative run status");
  }
  const snapshot = await readAuthoritativeRun();
  if (!snapshot) throw new Error(`cli-bridge lost run "${runId}" before terminal replay`);
  if (!snapshot.terminal || snapshot.status === "running") {
    throw new Error(`cli-bridge run "${runId}" remained active after its stream ended`);
  }
  if (snapshot.status === "unknown") {
    if (!snapshot.controlRef) throw new Error("cli-bridge run status omitted exact run coordinates");
    throw new CliBridgeRunEndUnprovenError(snapshot.controlRef);
  }
  return snapshot;
}

function cancelledEvent(detail: string): AgentEnvironmentEvent {
  return {
    type: "status",
    data: { status: "cancelled", error: detail },
    normalized: { type: "status", status: "cancelled", detail },
  };
}

function failedEvent(detail: string): AgentEnvironmentEvent {
  return {
    type: "status",
    data: { status: "failed", error: detail },
    normalized: { type: "status", status: "failed", detail },
  };
}

async function readFullCliBridgeResult(
  options: CliBridgeProviderOptions,
  requestBody: string,
  transport: CliBridgeTransport,
  signal?: AbortSignal,
  onResponse?: (response: CliBridgeResponse) => void,
): Promise<{
  text: string;
  finishReason: string;
  usage?: TokenUsage;
  modelRequests?: number;
  identity?: ReturnType<typeof responseIdentityFromOpenAi>;
  providerUsage?: Record<string, unknown>;
  model?: string;
  system_fingerprint?: string;
}> {
  const body = safeJson(requestBody);
  if (!body) throw new Error("cli-bridge replay request is not valid JSON");
  const response = await transport.fetch(`${trimSlash(options.baseUrl)}/v1/chat/completions`, {
    method: "POST",
    headers: requestHeaders(options),
    body: JSON.stringify({ ...body, stream: false }),
    ...(signal ? { signal } : {}),
  });
  const responseText = await readBoundedCliBridgeResponse(
    response,
    MAX_CLI_BRIDGE_RESULT_RESPONSE_BYTES,
    signal,
  );
  onResponse?.(response);
  if (!response.ok) {
    const error = cliBridgeError(safeJson(responseText));
    if (error?.type === "run_cancelled") {
      throw new CliBridgeRunCancelledError(cliBridgeErrorMessage(error));
    }
    throw new Error(`cli-bridge replay result ${response.status}: ${responseText}`);
  }
  const parsed = safeJson(responseText);
  const error = cliBridgeError(parsed);
  if (error) {
    if (error.type === "run_cancelled") {
      throw new CliBridgeRunCancelledError(cliBridgeErrorMessage(error));
    }
    throw new Error(`cli-bridge replay result failed: ${cliBridgeErrorMessage(error)}`);
  }
  const choice = Array.isArray(parsed?.choices) ? parsed.choices[0] : undefined;
  const message =
    choice?.message && typeof choice.message === "object"
      ? choice.message as Record<string, unknown>
      : undefined;
  if (
    typeof message?.content !== "string" ||
    typeof choice?.finish_reason !== "string"
  ) {
    throw new Error("cli-bridge replay result returned an invalid completion");
  }
  if (choice.finish_reason === "error" || choice.finish_reason === "timeout") {
    throw new Error(`cli-bridge replay result ended ${choice.finish_reason}`);
  }
  const usage = usageFromOpenAi(parsed?.usage);
  const modelRequests = modelRequestsFromOpenAi(parsed?.usage);
  const responseIdentity = responseIdentityFromOpenAi(parsed);
  return {
    text: message.content,
    finishReason: choice.finish_reason,
    ...(usage ? { usage } : {}),
    providerUsage: providerUsageFromOpenAi(parsed?.usage),
    identity: responseIdentity,
    ...(modelRequests === undefined ? {} : { modelRequests }),
    ...(responseIdentity?.model === undefined ? {} : { model: responseIdentity.model }),
    ...(responseIdentity?.system_fingerprint === undefined
      ? {}
      : { system_fingerprint: responseIdentity.system_fingerprint }),
  };
}

function cliBridgeError(
  parsed: Record<string, unknown> | null,
): Record<string, unknown> | undefined {
  const error = parsed?.error;
  return error && typeof error === "object" && !Array.isArray(error)
    ? error as Record<string, unknown>
    : undefined;
}

function cliBridgeErrorMessage(error: Record<string, unknown>): string {
  return typeof error.message === "string" ? error.message : "cli-bridge replay failed";
}
