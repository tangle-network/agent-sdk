import {
  AgentExactRunControlRefSchema,
  AgentInteractiveSessionStatusSchema,
  type AgentExactRunControlRef,
  type AgentRunControlRef,
  type TokenUsage,
} from "@tangle-network/agent-interface";
import {
  AgentTurnResultSchema,
  type AgentEnvironmentEvent,
  type AgentSession,
  type AgentSessionStatus,
  type AgentTurnResult,
} from "@tangle-network/agent-interface/environment-provider";
import { CliBridgeInteractiveError, interactiveEnvelopeData } from "./interactive.js";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import { retainedCanonicalEvent } from "./retained-canonical-event.js";
import { cliBridgeCancellationSignal, waitForOperation } from "./retained-control.js";
import { addTokenUsage, MAX_CLI_BRIDGE_RESULT_EVENTS } from "./retained-execution.js";
import type { CliBridgeTransport } from "./transport.js";
import {
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import { parseSse } from "./wire.js";

const TERMINAL_RUN_PREFIX = "interactive-run-";

/**
 * True for the run reference of a terminal session: `agentInteractiveSessionRunRef` derives the
 * run id from the start request's digest, and no structured Bridge run id has that form.
 */
export function isCliBridgeTerminalRunRef(ref: AgentRunControlRef | undefined): boolean {
  return (
    ref !== undefined &&
    ref.requestDigest !== undefined &&
    ref.runId === `${TERMINAL_RUN_PREFIX}${ref.requestDigest.slice("sha256:".length)}`
  );
}

export interface CreateCliBridgeTerminalObserverArgs {
  readonly options: CliBridgeProviderOptions;
  readonly transport: CliBridgeTransport;
  readonly providerName: string;
  readonly environmentId: string;
  readonly sessionId: string;
  readonly controlRef: AgentRunControlRef;
  /** The environment's open streams. `destroy` aborts them before it closes the transport. */
  readonly readers: Set<AbortController>;
  readonly isDestroyed: () => boolean;
}

/**
 * The observer of one terminal run: what the runner wrote to its own record while a person
 * used its terminal, as the canonical events of a structured run. The Bridge reads the record;
 * this reader parses no terminal bytes.
 *
 * It observes only. A terminal takes prompts and stops through `environment.interactive(ref)`,
 * under a control claim, so `prompt` and `cancel` here refuse and say so.
 */
export function createCliBridgeTerminalObserver(
  args: CreateCliBridgeTerminalObserverArgs,
): AgentSession {
  const { options, transport } = args;
  const controlRef = exactTerminalRunRef(args);
  const context = {
    runId: controlRef.runId,
    sessionId: controlRef.sessionId,
    executionId: controlRef.executionId,
  };
  const sessionUrl = (suffix = ""): string =>
    `${trimSlash(options.baseUrl)}/v1/interactive/${encodeURIComponent(controlRef.sessionId)}${suffix}`;
  const assertLive = (): void => {
    if (args.isDestroyed()) throw new Error("cli-bridge environment is destroyed");
  };

  async function* events(
    eventOptions?: { since?: string; executionId?: string; signal?: AbortSignal },
  ): AsyncGenerator<AgentEnvironmentEvent> {
    assertLive();
    if (eventOptions?.executionId !== undefined && eventOptions.executionId !== controlRef.executionId) {
      throw new Error(
        `cli-bridge terminal session "${controlRef.sessionId}" has no execution "${eventOptions.executionId}"`,
      );
    }
    // `since` is the id of the last event the caller holds; the Bridge takes the first one wanted.
    const since = eventOptions?.since;
    if (since !== undefined && !/^(?:0|[1-9]\d{0,15})$/u.test(since)) {
      throw new RangeError("terminal observer `since` must be an event id this stream emitted");
    }
    const signal = eventOptions?.signal;
    signal?.throwIfAborted();
    const stream = new AbortController();
    const streamSignal = signal === undefined ? stream.signal : AbortSignal.any([signal, stream.signal]);
    args.readers.add(stream);
    try {
      const response = await transport.fetch(
        `${sessionUrl("/events")}${since === undefined ? "" : `?since=${Number(since) + 1}`}`,
        {
          method: "GET",
          headers: { ...requestHeaders(options), accept: "text/event-stream" },
          signal: streamSignal,
        },
      );
      if (!response.ok || response.body === null) {
        const text = await readBoundedCliBridgeResponse(
          response,
          MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
          streamSignal,
        );
        interactiveEnvelopeData(response.status, text, "terminal observer stream");
        throw new CliBridgeInteractiveError(
          "invalid_response",
          response.status,
          `cli-bridge terminal observer stream returned HTTP ${response.status} without a stream`,
        );
      }
      for await (const frame of parseSse(response.body)) {
        // The Bridge names the event type inside the envelope, not on the SSE frame.
        const type = (JSON.parse(frame.data) as { event?: { type?: unknown } }).event?.type;
        const event = retainedCanonicalEvent(
          { ...frame, ...(typeof type === "string" ? { event: type } : {}) },
          context,
        );
        if (event === undefined) {
          throw new CliBridgeInteractiveError(
            "invalid_response",
            0,
            "cli-bridge terminal observer sent a frame without a canonical event",
          );
        }
        yield event;
      }
      // The Bridge ends this stream when the runner exits. A stream cut earlier ends the same way:
      // the caller reads `status()` and, while it says running, reads again from its last event id.
      signal?.throwIfAborted();
    } catch (error) {
      // Environment destroy ends this client's reading without an error.
      if (stream.signal.aborted && signal?.aborted !== true) return;
      throw error;
    } finally {
      stream.abort();
      args.readers.delete(stream);
    }
  }

  return {
    id: controlRef.sessionId,
    get controlRef() {
      return controlRef;
    },
    async status(statusOptions): Promise<AgentSessionStatus | null> {
      assertLive();
      const signal = statusOptions?.signal;
      signal?.throwIfAborted();
      const timeoutSignal = cliBridgeCancellationSignal(options);
      const operationSignal = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);
      const response = await waitForOperation(
        transport.fetch(sessionUrl(), { method: "GET", headers: requestHeaders(options), signal: operationSignal }),
        operationSignal,
      );
      const text = await waitForOperation(
        readBoundedCliBridgeResponse(response, MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES, operationSignal),
        operationSignal,
      );
      let data: unknown;
      try {
        data = interactiveEnvelopeData(response.status, text, "terminal status");
      } catch (error) {
        // Sessions live in the Bridge's memory: one it does not hold is not this run any more.
        if (error instanceof CliBridgeInteractiveError && error.code === "unknown_session") return null;
        throw error;
      }
      const status = AgentInteractiveSessionStatusSchema.parse((data as { status?: unknown } | null)?.status);
      if (status.ref.run.runId !== controlRef.runId) return null;
      if (status.state === "running") return "running";
      if (status.state === "unknown") return "unknown";
      if (status.reason === "stopped") return "cancelled";
      return status.reason === "exited" && status.exitCode === 0 ? "completed" : "failed";
    },
    events,
    async result(resultOptions): Promise<AgentTurnResult> {
      const kept: AgentEnvironmentEvent[] = [];
      let count = 0;
      let firstEventId: string | undefined;
      let usage: TokenUsage | undefined;
      let modelRequests = 0;
      let lastMessage: string | undefined;
      const parts = new Map<string, string>();
      let ending: { status: string; detail?: string } | undefined;
      // Reads from the oldest event the Bridge retains and returns when the runner has exited.
      for await (const event of events({ signal: resultOptions?.signal })) {
        firstEventId ??= event.id;
        if (count < MAX_CLI_BRIDGE_RESULT_EVENTS) kept.push(event);
        else kept[count % MAX_CLI_BRIDGE_RESULT_EVENTS] = event;
        count += 1;
        if (event.usage !== undefined) {
          usage = addTokenUsage(usage, event.usage, event.usageMode);
          modelRequests += 1;
        }
        const normalized = event.normalized;
        if (normalized?.type === "message.part.updated" && normalized.part.type === "text") {
          if (normalized.part.messageID !== lastMessage) {
            lastMessage = normalized.part.messageID;
            parts.clear();
          }
          parts.set(normalized.part.id, normalized.part.text);
        } else if (normalized?.type === "status") {
          ending = {
            status: normalized.status,
            ...(typeof normalized.detail === "string" ? { detail: normalized.detail } : {}),
          };
        }
      }
      // The runner's last status names how the process ended: `exited`, `exited:<code>` or `stopped`.
      const exited = ending?.detail === "exited" || ending?.detail === "stopped" ||
        ending?.detail?.startsWith("exited:") === true;
      if (!exited) {
        throw new CliBridgeInteractiveError(
          "stream_interrupted",
          0,
          "the terminal observer stream ended before the runner's exit; read the result again once status() is not running",
        );
      }
      const success = ending?.status === "completed";
      return AgentTurnResultSchema.parse({
        // What the runner said last: the text parts of its final message.
        text: [...parts.values()].join(""),
        success,
        ...(success ? {} : { error: `the terminal run ended ${ending?.status} (${ending?.detail})` }),
        sessionId: controlRef.sessionId,
        ...(usage === undefined ? {} : { usage }),
        metadata: {
          runId: controlRef.runId,
          executionId: controlRef.executionId,
          requestDigest: controlRef.requestDigest,
          status: ending?.status,
          detail: ending?.detail,
          modelRequests,
          events: count,
          // "1" when the sums cover the whole run. A later id means the Bridge had already dropped
          // the run's earlier events, so `usage` and `modelRequests` cover only what it still held.
          ...(firstEventId === undefined ? {} : { firstEventId }),
        },
        events: count <= MAX_CLI_BRIDGE_RESULT_EVENTS
          ? kept
          : [
              ...kept.slice(count % MAX_CLI_BRIDGE_RESULT_EVENTS),
              ...kept.slice(0, count % MAX_CLI_BRIDGE_RESULT_EVENTS),
            ],
      });
    },
    async prompt(): Promise<AgentTurnResult> {
      throw new Error(
        "a cli-bridge terminal run takes prompts through environment.interactive(ref).sendPrompt under a control claim, not session.prompt()",
      );
    },
    async cancel(): Promise<void> {
      throw new Error(
        "a cli-bridge terminal run stops through environment.interactive(ref).stop under a control claim, not session.cancel()",
      );
    },
  };
}

function exactTerminalRunRef(args: CreateCliBridgeTerminalObserverArgs): AgentExactRunControlRef {
  const controlRef = Object.freeze(AgentExactRunControlRefSchema.parse(args.controlRef));
  if (
    !isCliBridgeTerminalRunRef(controlRef) ||
    controlRef.provider !== args.providerName ||
    controlRef.environmentId !== args.environmentId ||
    controlRef.sessionId !== args.sessionId
  ) {
    throw new Error("cli-bridge terminal run reference does not bind to this session");
  }
  return controlRef;
}
