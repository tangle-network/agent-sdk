import {
  AgentInteractiveSessionAttachSchema,
  AgentInteractiveSessionControlClaimAcknowledgementSchema,
  AgentInteractiveSessionControlClaimRequestSchema,
  AgentInteractiveSessionControlClaimSchema,
  AgentInteractiveSessionPromptAcknowledgementSchema,
  AgentInteractiveSessionPromptCommandSchema,
  AgentInteractiveSessionRefSchema,
  AgentInteractiveSessionStatusSchema,
  AgentInteractiveSessionStopAcknowledgementSchema,
  AgentInteractiveSessionStopCommandSchema,
  TerminalDetachAckSchema,
  TerminalInputSchema,
  TerminalOutputEventSchema,
  TerminalReplayWindowSchema,
  TerminalResizeSchema,
  TerminalSessionRefSchema,
  agentInteractiveSessionControlClaimAcknowledgementMatchesRequest,
  agentInteractiveSessionControlClaimMatchesRef,
  agentInteractiveSessionPromptAcknowledgementMatchesCommand,
  agentInteractiveSessionRefMatchesStart,
  agentInteractiveSessionStatusMatchesRef,
  agentInteractiveSessionStopAcknowledgementMatchesCommand,
  canonicalCandidateDigest,
  exactAgentInteractiveSessionStart,
} from "@tangle-network/agent-interface";
import type {
  AgentInteractiveSession,
  AgentInteractiveSessionControlClaim,
  AgentInteractiveSessionRef,
  AgentInteractiveSessionStart,
  AgentInteractiveSessionStatus,
  AgentInteractiveTerminalSession,
  HarnessType,
  TerminalDetachAck,
  TerminalOutputEvent,
  TerminalReplayWindow,
  TerminalSessionRef,
} from "@tangle-network/agent-interface";
import type { AgentEnvironmentCapabilities } from "@tangle-network/agent-interface/environment-provider";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import { cliBridgeCancellationSignal, waitForOperation } from "./retained-control.js";
import type { CliBridgeRequest, CliBridgeTransport } from "./transport.js";
import {
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  MAX_CLI_BRIDGE_RESULT_RESPONSE_BYTES,
  createCliBridgeTransport,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import { parseSse, safeJson } from "./wire.js";

type InteractiveAgentCapability = NonNullable<AgentEnvironmentCapabilities["interactiveAgent"]>;

const INTERACTIVE_FLAGS = [
  "start",
  "control",
  "status",
  "attach",
  "reattach",
  "sendPrompt",
  "input",
  "resize",
  "stop",
] as const satisfies readonly (keyof InteractiveAgentCapability)[];

/**
 * A terminal request the Bridge refused, or an answer that is not the terminal contract.
 *
 * `code` is the Bridge's own (`unknown_session`, `unknown_connection`, `stale_control`,
 * `control_expired`, `ref_mismatch`, `session_running`, `session_limit`, `not_running`,
 * `cursor_evicted`, `runner_missing`, `terminal_unavailable`, `unsupported_start`, ...).
 * Two codes are this adapter's: `invalid_response` for an answer outside the contract, and
 * `stream_interrupted` for a terminal stream that ended while the runner was still running.
 */
export class CliBridgeInteractiveError extends Error {
  readonly code: string;
  /** The HTTP status of the refusal; 0 when the failure has none. */
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "CliBridgeInteractiveError";
    this.code = code;
    this.status = status;
  }
}

/** Exact terminal session operations of one Bridge environment. */
export interface CliBridgeInteractiveAgentRegistry {
  start(
    request: AgentInteractiveSessionStart,
    options?: { signal?: AbortSignal },
  ): Promise<AgentInteractiveSessionRef>;
  get(ref: AgentInteractiveSessionRef): AgentInteractiveSession;
}

/**
 * What one Bridge offers as `interactiveAgent` for one runner, read from `GET /v1/interactive`.
 *
 * Undefined when the Bridge has no terminal routes (404), when the runner's binary is not
 * installed there, or when the Bridge does not offer the operations every session handle has.
 * Any other refusal is thrown: the caller asked for terminals and the Bridge did not answer.
 */
export async function discoverCliBridgeInteractiveAgent(
  options: CliBridgeProviderOptions,
  harness: HarnessType,
): Promise<InteractiveAgentCapability | undefined> {
  const transport = createCliBridgeTransport(options);
  try {
    const signal = cliBridgeCancellationSignal(options);
    const response = await waitForOperation(
      transport.fetch(`${trimSlash(options.baseUrl)}/v1/interactive`, {
        method: "GET",
        headers: requestHeaders(options),
        signal,
      }),
      signal,
    );
    // The listing carries every session's status, so it can outgrow a control answer.
    const text = await waitForOperation(
      readBoundedCliBridgeResponse(response, MAX_CLI_BRIDGE_RESULT_RESPONSE_BYTES, signal),
      signal,
    );
    if (response.status === 404) return undefined;
    const data = record(envelopeData(response.status, text, "terminal discovery"));
    const flags = record(data?.interactiveAgent);
    const runner = record(record(data?.runners)?.[harness]);
    if (flags === undefined || INTERACTIVE_FLAGS.some((flag) => typeof flags[flag] !== "boolean")) {
      throw new CliBridgeInteractiveError(
        "invalid_response",
        response.status,
        "cli-bridge terminal discovery returned no interactiveAgent flags",
      );
    }
    if (runner?.installed !== true) return undefined;
    // Every session handle has these five operations, so a Bridge without one offers no handle.
    if (!flags.start || !flags.control || !flags.status || !flags.attach || !flags.stop) {
      return undefined;
    }
    return Object.fromEntries(
      INTERACTIVE_FLAGS.map((flag) => [flag, flags[flag]]),
    ) as InteractiveAgentCapability;
  } finally {
    await transport.close();
  }
}

/** Share concurrent terminal discovery without keeping an answer the Bridge may have outgrown. */
export function cachedCliBridgeInteractiveAgentDiscovery(
  options: CliBridgeProviderOptions,
): (harness: HarnessType) => Promise<InteractiveAgentCapability | undefined> {
  const pending = new Map<HarnessType, Promise<InteractiveAgentCapability | undefined>>();
  return (harness) => {
    const existing = pending.get(harness);
    if (existing) return existing;
    const discovery = discoverCliBridgeInteractiveAgent(options, harness);
    pending.set(harness, discovery);
    void discovery.finally(() => {
      if (pending.get(harness) === discovery) pending.delete(harness);
    }).catch(() => {});
    return discovery;
  };
}

export interface CreateCliBridgeInteractiveAgentRegistryArgs {
  readonly options: CliBridgeProviderOptions;
  readonly transport: CliBridgeTransport;
  readonly providerName: string;
  readonly environmentId: string;
  readonly capability: InteractiveAgentCapability;
  /** The environment's open stream readers. Destroying the environment aborts each one. */
  readonly readers: Set<AbortController>;
  readonly isDestroyed: () => boolean;
}

/**
 * Adapt the Bridge's terminal routes (`/v1/interactive`) to exact interactive sessions.
 *
 * The Bridge owns the runner process, its pseudo-terminal, the admission receipt, operation
 * replay and control generations. This adapter validates each returned value and keeps no
 * second record of any of those facts. A terminal lives in the Bridge until its runner exits
 * or `stop` ends it: detaching, closing a terminal handle or destroying the environment only
 * ends this client's reading.
 */
export function createCliBridgeInteractiveAgentRegistry(
  args: CreateCliBridgeInteractiveAgentRegistryArgs,
): CliBridgeInteractiveAgentRegistry {
  const { options, transport, providerName, environmentId } = args;
  const sessionUrl = (sessionId: string, suffix = ""): string =>
    `${trimSlash(options.baseUrl)}/v1/interactive/${encodeURIComponent(sessionId)}${suffix}`;

  const assertLive = (): void => {
    if (args.isDestroyed()) throw new Error("cli-bridge environment is destroyed");
  };

  /** One bounded control request. The answer is the `data` of the Bridge's envelope. */
  const call = async (
    method: CliBridgeRequest["method"],
    url: string,
    body: unknown,
    signal: AbortSignal | undefined,
    action: string,
  ): Promise<unknown> => {
    assertLive();
    signal?.throwIfAborted();
    const timeoutSignal = cliBridgeCancellationSignal(options);
    const operationSignal = signal === undefined
      ? timeoutSignal
      : AbortSignal.any([signal, timeoutSignal]);
    const response = await waitForOperation(
      transport.fetch(url, {
        method,
        headers: requestHeaders(options),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: operationSignal,
      }),
      operationSignal,
    );
    const text = await waitForOperation(
      readBoundedCliBridgeResponse(response, MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES, operationSignal),
      operationSignal,
    );
    return envelopeData(response.status, text, action);
  };

  const exactRef = (value: AgentInteractiveSessionRef): AgentInteractiveSessionRef => {
    const ref = AgentInteractiveSessionRefSchema.parse(value);
    if (ref.run.provider !== providerName || ref.run.environmentId !== environmentId) {
      throw new Error("the interactive agent reference belongs to a different environment");
    }
    return ref;
  };

  const assertRef = (
    expected: AgentInteractiveSessionRef,
    candidate: AgentInteractiveSessionRef,
  ): void => {
    if (canonicalCandidateDigest(expected) !== canonicalCandidateDigest(candidate)) {
      throw new Error("the command names a different interactive session than this handle");
    }
  };

  /** A claim for another process, or one past its expiry, is refused before any request. */
  const assertActiveControl = (
    ref: AgentInteractiveSessionRef,
    control: AgentInteractiveSessionControlClaim,
  ): void => {
    if (!agentInteractiveSessionControlClaimMatchesRef(ref, control)) {
      throw new Error("the interactive control claim belongs to another process");
    }
    if (Date.parse(control.expiresAt) <= Date.now()) {
      throw new Error("the interactive control claim has expired");
    }
  };

  return {
    async start(request, startOptions): Promise<AgentInteractiveSessionRef> {
      const exact = exactAgentInteractiveSessionStart(request);
      if (exact.run.provider !== providerName || exact.run.environmentId !== environmentId) {
        throw new Error("the interactive start request belongs to a different environment");
      }
      const data = record(await call(
        "POST",
        sessionUrl(exact.run.sessionId),
        exact,
        startOptions?.signal,
        "terminal start",
      ));
      const ref = AgentInteractiveSessionRefSchema.parse(data?.ref);
      const control = AgentInteractiveSessionControlClaimSchema.parse(data?.control);
      if (!agentInteractiveSessionRefMatchesStart(exact, ref)) {
        throw new Error(
          "the Bridge returned an interactive session with a different admission receipt",
        );
      }
      if (!agentInteractiveSessionControlClaimMatchesRef(ref, control)) {
        throw new Error("the Bridge returned a control claim for another process");
      }
      if (data?.state === "running") {
        assertActiveControl(ref, control);
        if (typeof data.streamUrl !== "string" || data.streamUrl.length === 0) {
          throw new Error("the Bridge returned a running session without a stream");
        }
      } else if (data?.state !== "exited") {
        throw new Error("the Bridge returned an interactive session in no known state");
      }
      return ref;
    },

    get(value): AgentInteractiveSession {
      const ref = exactRef(value);
      const sessionId = ref.run.sessionId;

      const status = async (statusOptions?: {
        signal?: AbortSignal;
      }): Promise<AgentInteractiveSessionStatus> => {
        let data: Record<string, unknown> | undefined;
        try {
          data = record(await call(
            "GET",
            sessionUrl(sessionId),
            undefined,
            statusOptions?.signal,
            "terminal status",
          ));
        } catch (error) {
          // Sessions live in the Bridge's memory, so a restarted Bridge knows none of them.
          if (!(error instanceof CliBridgeInteractiveError) || error.code !== "unknown_session") {
            throw error;
          }
          return AgentInteractiveSessionStatusSchema.parse({
            state: "unknown",
            ref,
            message: "the Bridge no longer knows this interactive agent session",
            retryable: false,
          });
        }
        const observed = AgentInteractiveSessionStatusSchema.parse(data?.status);
        if (!agentInteractiveSessionStatusMatchesRef(ref, observed)) {
          throw new Error("the Bridge reported a different interactive agent session identity");
        }
        return observed;
      };

      const attach: AgentInteractiveSession["attach"] = async (request, attachOptions) => {
        const exact = AgentInteractiveSessionAttachSchema.parse(request);
        assertActiveControl(ref, exact.control);
        const data = record(await call(
          "POST",
          sessionUrl(sessionId, "/terminal/attach"),
          { ref, ...exact },
          attachOptions?.signal,
          "terminal attach",
        ));
        let terminalRef: TerminalSessionRef;
        let cursors: TerminalReplayWindow;
        try {
          terminalRef = TerminalSessionRefSchema.parse(data?.ref);
          cursors = TerminalReplayWindowSchema.parse(data?.cursors);
          const returnedControl = AgentInteractiveSessionControlClaimSchema.parse(data?.control);
          if (
            (data?.status !== "attached" && data?.status !== "reattached") ||
            canonicalCandidateDigest(returnedControl) !== canonicalCandidateDigest(exact.control) ||
            terminalRef.terminalSessionId !== sessionId ||
            terminalRef.parentExecutionId !== ref.run.executionId ||
            terminalRef.connectionId === undefined
          ) {
            throw new Error("the Bridge returned a terminal with a different interactive identity");
          }
        } catch (error) {
          // The Bridge holds a connection for the answer this adapter refused.
          const connectionId = record(data?.ref)?.connectionId;
          if (typeof connectionId === "string") {
            await call(
              "POST",
              sessionUrl(sessionId, "/terminal/detach"),
              { connectionId },
              undefined,
              "terminal detach",
            ).catch(() => undefined);
          }
          throw error;
        }
        return attachedTerminal({
          options,
          transport,
          call,
          url: (suffix) => sessionUrl(sessionId, suffix),
          sessionId,
          connectionId: terminalRef.connectionId!,
          ref: terminalRef,
          cursors,
          control: exact.control,
          readers: args.readers,
          assertLive,
        });
      };

      return {
        ref,
        async claimControl(request, claimOptions) {
          const exact = AgentInteractiveSessionControlClaimRequestSchema.parse(request);
          assertRef(ref, exact.ref);
          const acknowledgement = AgentInteractiveSessionControlClaimAcknowledgementSchema.parse(
            await call(
              "POST",
              sessionUrl(sessionId, "/control"),
              exact,
              claimOptions?.signal,
              "terminal control claim",
            ),
          );
          if (
            !agentInteractiveSessionControlClaimAcknowledgementMatchesRequest(exact, acknowledgement)
          ) {
            throw new Error(
              "the Bridge returned a control claim acknowledgement for another request",
            );
          }
          return acknowledgement;
        },
        status,
        attach,
        ...(args.capability.sendPrompt
          ? {
              async sendPrompt(command, promptOptions) {
                const exact = AgentInteractiveSessionPromptCommandSchema.parse(command);
                assertRef(ref, exact.ref);
                assertActiveControl(ref, exact.control);
                const acknowledgement = AgentInteractiveSessionPromptAcknowledgementSchema.parse(
                  await call(
                    "POST",
                    sessionUrl(sessionId, "/prompt"),
                    exact,
                    promptOptions?.signal,
                    "terminal prompt",
                  ),
                );
                if (
                  !agentInteractiveSessionPromptAcknowledgementMatchesCommand(exact, acknowledgement)
                ) {
                  throw new Error("the Bridge returned a prompt acknowledgement for another request");
                }
                return acknowledgement;
              },
            } satisfies Pick<AgentInteractiveSession, "sendPrompt">
          : {}),
        async stop(command, stopOptions) {
          const exact = AgentInteractiveSessionStopCommandSchema.parse(command);
          assertRef(ref, exact.ref);
          assertActiveControl(ref, exact.control);
          const acknowledgement = AgentInteractiveSessionStopAcknowledgementSchema.parse(
            await call("DELETE", sessionUrl(sessionId), exact, stopOptions?.signal, "terminal stop"),
          );
          if (!agentInteractiveSessionStopAcknowledgementMatchesCommand(exact, acknowledgement)) {
            throw new Error("the Bridge returned a stop acknowledgement for another request");
          }
          return acknowledgement;
        },
      };
    },
  };
}

interface AttachedTerminalArgs {
  readonly options: CliBridgeProviderOptions;
  readonly transport: CliBridgeTransport;
  readonly call: (
    method: CliBridgeRequest["method"],
    url: string,
    body: unknown,
    signal: AbortSignal | undefined,
    action: string,
  ) => Promise<unknown>;
  readonly url: (suffix: string) => string;
  readonly sessionId: string;
  readonly connectionId: string;
  readonly ref: TerminalSessionRef;
  readonly cursors: TerminalReplayWindow;
  readonly control: AgentInteractiveSessionControlClaim;
  readonly readers: Set<AbortController>;
  readonly assertLive: () => void;
}

/**
 * One attached connection to a runner's terminal.
 *
 * The Bridge forgets a connection once its last stream closes, and answers `unknown_connection`
 * for it afterwards. A client whose stream ended while the runner still runs attaches again and
 * reads from the cursor after the last frame it holds.
 */
function attachedTerminal(args: AttachedTerminalArgs): AgentInteractiveTerminalSession {
  const { options, transport, call, connectionId } = args;
  const control = Object.freeze({ ...args.control });
  let ref = args.ref;
  let cursors = args.cursors;
  // Set from the moment a detach is sent: the Bridge closes this connection's streams before it
  // answers, and a stream that ends for that reason is not an interrupted one.
  let detached: Promise<TerminalDetachAck> | undefined;
  const streams = new Set<AbortController>();

  const detach = (detachOptions?: { signal?: AbortSignal }): Promise<TerminalDetachAck> => {
    if (detached !== undefined) return detached;
    const attempt = (async () => {
      const acknowledgement = TerminalDetachAckSchema.parse(await call(
        "POST",
        args.url("/terminal/detach"),
        { connectionId },
        detachOptions?.signal,
        "terminal detach",
      ));
      for (const stream of streams) stream.abort();
      return acknowledgement;
    })();
    detached = attempt;
    // A failed detach left the connection as it was, so the next call asks again.
    attempt.catch(() => {
      if (detached === attempt) detached = undefined;
    });
    return attempt;
  };

  return {
    get ref() {
      return ref;
    },
    get cursors() {
      return cursors;
    },
    control,
    async input(input, inputOptions) {
      const exact = TerminalInputSchema.parse(input);
      await call(
        "POST",
        args.url("/terminal/input"),
        { connectionId, control, ...exact },
        inputOptions?.signal,
        "terminal input",
      );
    },
    async resize(resize, resizeOptions) {
      const exact = TerminalResizeSchema.parse(resize);
      const applied = TerminalResizeSchema.parse(await call(
        "POST",
        args.url("/terminal/resize"),
        { connectionId, control, ...exact },
        resizeOptions?.signal,
        "terminal resize",
      ));
      ref = { ...ref, ...applied };
    },
    detach,
    // The Bridge has one way to end a connection. Only `stop` ends the runner.
    close: detach,
    async *events(eventOptions): AsyncGenerator<TerminalOutputEvent> {
      args.assertLive();
      if (detached !== undefined) {
        throw new CliBridgeInteractiveError(
          "unknown_connection",
          0,
          "this terminal handle is detached; attach again",
        );
      }
      const since = eventOptions?.since;
      if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) {
        throw new RangeError("terminal events `since` must be a non-negative integer");
      }
      const signal = eventOptions?.signal;
      signal?.throwIfAborted();
      const stream = new AbortController();
      const streamSignal = signal === undefined
        ? stream.signal
        : AbortSignal.any([signal, stream.signal]);
      streams.add(stream);
      args.readers.add(stream);
      let finished = false;
      try {
        const response = await transport.fetch(
          `${args.url("/terminal")}?connectionId=${encodeURIComponent(connectionId)}${
            since === undefined ? "" : `&since=${since}`
          }`,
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
          envelopeData(response.status, text, "terminal stream");
          throw new CliBridgeInteractiveError(
            "invalid_response",
            response.status,
            `cli-bridge terminal stream returned HTTP ${response.status} without a stream`,
          );
        }
        for await (const frame of parseSse(response.body)) {
          const event = TerminalOutputEventSchema.parse(JSON.parse(frame.data));
          if (event.type === "output") {
            cursors = { earliest: cursors.earliest, latest: Math.max(cursors.latest, event.seq) };
          } else if (event.type === "resize") {
            ref = { ...ref, cols: event.cols, rows: event.rows };
          } else if (event.type === "exit") {
            ref = {
              ...ref,
              isRunning: false,
              ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
              ...(event.exitSignal === undefined ? {} : { exitSignal: event.exitSignal }),
            };
          }
          // The Bridge ends a stream after the runner's exit and after an error frame.
          finished = event.type === "exit" || event.type === "error";
          yield event;
          if (finished) return;
        }
        if (stream.signal.aborted || detached !== undefined) return;
        signal?.throwIfAborted();
        throw new CliBridgeInteractiveError(
          "stream_interrupted",
          0,
          `the terminal stream ended while the runner was running; attach again and read from cursor ${cursors.latest + 1}`,
        );
      } catch (error) {
        // Detach, close and environment destroy end this client's reading without an error.
        const ended = stream.signal.aborted || detached !== undefined;
        if (ended && !finished && signal?.aborted !== true) return;
        throw error;
      } finally {
        stream.abort();
        streams.delete(stream);
        args.readers.delete(stream);
      }
    },
  };
}

/** The `data` of a `{ success, data }` answer, or the Bridge's refusal as an error. */
export { envelopeData as interactiveEnvelopeData };
function envelopeData(status: number, text: string, action: string): unknown {
  const body = safeJson(text);
  if (status >= 200 && status < 300 && body?.success === true && "data" in body) {
    return body.data;
  }
  const refusal = record(body?.error);
  const code = refusal?.code;
  const message = refusal?.message;
  if (body?.success === false && typeof code === "string" && typeof message === "string") {
    throw new CliBridgeInteractiveError(
      code,
      status,
      `cli-bridge ${action} was refused (${code}): ${message}`,
    );
  }
  throw new CliBridgeInteractiveError(
    "invalid_response",
    status,
    `cli-bridge ${action} returned HTTP ${status} outside the terminal contract: ${text.slice(0, 300)}`,
  );
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
