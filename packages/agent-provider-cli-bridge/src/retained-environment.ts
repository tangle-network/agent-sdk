import type {
  AgentEnvironment,
  AgentEnvironmentCapabilities,
  AgentEnvironmentCreation,
  AgentEnvironmentDestroyResult,
  AgentEnvironmentEvent,
  AgentEnvironmentObservation,
  AgentSession,
  AgentSessionStatus,
  AgentTurnInput,
  AgentTurnResult,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import type {
  AgentExactRunControlRef,
  AgentRunCancellationAcknowledgement,
  AgentRunControlRef,
  AgentRunSteerAcknowledgement,
  AgentRunSteerRequest,
  ContextTransferRequest,
  ContextTransferReceipt,
  ExecutionUsageLog,
} from "@tangle-network/agent-interface";
import { createExecutionUsageLog } from "@tangle-network/agent-interface";
import type {
  AgentNativeContextContinuationOptions,
  AgentNativeContextContinuationResult,
  NativeContextContinuationRequest,
} from "@tangle-network/agent-interface";
import {
  agentSessionStatusFromRun,
  cancelCliBridgeRun,
  cancelExactCliBridgeRun,
  CliBridgeCancellationUnprovenError,
  CliBridgeEnvironmentCloseError,
  CliBridgeSessionCloseUnprovenError,
  closeExactCliBridgeSession,
  getCliBridgeRun,
} from "./retained-control.js";
import {
  collectCliBridgeTurnResult,
  dispatchCliBridgeTurn,
  streamCliBridgeSessionEvents,
  streamTrackedCliBridgeTurn,
} from "./retained-execution.js";
import { observeCliBridgeEnvironment } from "./observation.js";
import { createCliBridgeUsageTotal } from "./usage-total.js";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import { cliBridgeInteractionResponder } from "./interaction-response.js";
import {
  assertCliBridgeTurnControls,
  assertCliBridgeTurnModel,
  continueCliBridgeNative,
  readCliBridgeNativeContextBoundary,
  supportsCliBridgeNativeContinuation,
  supportsCliBridgeNativeAdmissionControl,
  supportsCliBridgeNativeInteractions,
  supportsCliBridgeNativeSession,
  type CliBridgeNativeSessionCache,
} from "./retained-native.js";
import { steerCliBridgeRun, type CliBridgeSteerReceipts } from "./retained-steer.js";
import {
  assertRunMatchesControlRef,
  exactControlRefForSession,
  prepareCliBridgeRun,
  runFromControlRef,
  type CliBridgeRun,
  type CliBridgeSessionState,
} from "./retained-run-state.js";
import { createCliBridgeInteractiveAgentRegistry } from "./interactive.js";
import { createCliBridgeTerminalObserver, isCliBridgeTerminalRunRef } from "./interactive-observer.js";
import { createCliBridgeTransport } from "./transport.js";
import type { CliBridgeTransport } from "./transport.js";

export interface CreateCliBridgeEnvironmentArgs {
  readonly acceptedContextTransfer?: ContextTransferRequest;
  readonly contextTransferReceipt?: ContextTransferReceipt;
  readonly options: CliBridgeProviderOptions;
  readonly providerName: string;
  readonly environmentInput: CreateAgentEnvironmentInput;
  readonly environmentId: string;
  readonly allowDispatch: boolean;
  readonly cancelRunsOnDestroy: boolean;
  /**
   * The verdict of the create call that builds this environment. The create
   * path states `created` because it provisions the handle that tracks every
   * run it starts; the in-process idempotency helper supplies `replayed`; a
   * reconstruction through `get()` states nothing.
   */
  readonly creation?: AgentEnvironmentCreation;
  /**
   * The document this provider publishes. The environment offers an optional
   * operation only where the document claims it, so a caller never selects an
   * action the document did not carry.
   */
  readonly capabilities: AgentEnvironmentCapabilities;
  readonly selectedModel?: string;
  /** Called once this environment is retired, so the provider forgets its create request. */
  readonly onDestroyed?: () => void;
}

/**
 * One refusal for every call that would add a turn to a reconstructed
 * environment. Unless this provider created the environment and still holds
 * its create request, `provider.get()` rebuilds control of existing runs from
 * the opaque environment id alone, with no create request that a new native
 * session could reuse. Only `session.continueNative` advances a retained run
 * after reconstruction, and only where the Bridge proves `nativeContinuation`.
 */
function assertCliBridgeTurnAllowed(allowed: boolean, surface: string): void {
  if (allowed) return;
  throw new Error(
    `a reconstructed cli-bridge environment cannot start a turn through ${surface}; use session.continueNative, which requires the nativeContinuation capability`,
  );
}

/** An environment of this provider. */
export interface CliBridgeEnvironment extends AgentEnvironment {
  /**
   * Releases the environment. Read the answer: while `agentMayStillBeRunning` names a run, its agent
   * may still be working, and the environment must not be treated as gone.
   */
  destroy(options?: { signal?: AbortSignal }): Promise<void | AgentEnvironmentDestroyResult>;
}

export function createCliBridgeEnvironment(
  args: CreateCliBridgeEnvironmentArgs,
): CliBridgeEnvironment {
  const { options, providerName, environmentInput, environmentId } = args;
  const transport = createCliBridgeTransport(options);
  const runs = new Map<string, CliBridgeRun>();
  const sessions = new Map<string, CliBridgeSessionState>();
  const nativeSessions: CliBridgeNativeSessionCache = new Map();
  const steerReceipts: CliBridgeSteerReceipts = new Map();
  const readers = new Set<AbortController>();
  const usageLog = createExecutionUsageLog();
  // The document selects the transport for every runner: a route that proves a native session
  // runs each turn in that one retained process, and any other route runs one-shot.
  const useNativeSession = supportsCliBridgeNativeSession(args.capabilities);
  const useNativeInteractions = supportsCliBridgeNativeInteractions(args.capabilities);
  const requiresNativeOutput = environmentInput.providerOptions?.outputSchema !== undefined;
  if (
    requiresNativeOutput &&
    (args.capabilities.structuredOutput?.jsonSchema !== true ||
      args.capabilities.retainedControl === undefined)
  ) {
    throw new Error("CLI Bridge outputSchema requires exact native retained JSON-schema support");
  }
  const useNativeRetainedTransport = useNativeSession || requiresNativeOutput;
  const respondToInteraction = useNativeInteractions
    ? cliBridgeInteractionResponder({
        options,
        transport,
        providerName,
        environmentId,
      })
    : undefined;
  let destroyed = false;
  let closePromise: Promise<void | AgentEnvironmentDestroyResult> | undefined;
  // Terminal sessions exist exactly where the document carries `interactiveAgent`. A rebuilt
  // environment offers them too: a start request carries its own profile and replays exactly.
  const interactive = args.capabilities.interactiveAgent === undefined
    ? undefined
    : createCliBridgeInteractiveAgentRegistry({
        options,
        transport,
        providerName,
        environmentId,
        capability: args.capabilities.interactiveAgent,
        readers,
        isDestroyed: () => destroyed,
      });
  const stream = async function* (
    turn: AgentTurnInput,
  ): AsyncIterable<AgentEnvironmentEvent> {
    if (destroyed) throw new Error("cli-bridge environment is destroyed");
    assertCliBridgeTurnAllowed(args.allowDispatch, "environment.stream()");
    if (
      args.selectedModel !== undefined &&
      (args.capabilities.retainedControl !== undefined || args.acceptedContextTransfer !== undefined)
    ) {
      assertCliBridgeTurnModel(
        options,
        environmentInput,
        turn,
        args.selectedModel,
      );
    }
    assertCliBridgeTurnControls(args.capabilities, turn.interactions, turn.toolChoice);
    const prepared = prepareCliBridgeRun(
      options,
      environmentInput,
      turn,
      providerName,
      environmentId,
      useNativeRetainedTransport,
      args.acceptedContextTransfer,
    );
    const total = createCliBridgeUsageTotal();
    // A stream resumed after a cursor missed the earlier receipts. A later receipt then only proves
    // the recorded total out of date, until the Bridge states its own total. Cursor 0 misses none.
    let covered = turn.lastEventId === undefined || turn.lastEventId === "0";
    for await (const event of streamTrackedCliBridgeTurn(
      options,
      environmentInput,
      providerName,
      prepared,
      transport,
      runs,
      sessions,
      readers,
      nativeSessions,
      useNativeRetainedTransport,
    )) {
      if (total.add(event)) {
        covered ||= event.usageMode === "cumulative";
        usageLog.record(prepared.run.executionId, (covered ? total.usage : undefined) ?? "incomplete");
      }
      yield event;
    }
  };
  return {
    id: environmentId,
    provider: providerName,
    ...(args.creation === undefined ? {} : { creation: args.creation }),
    ...(environmentInput.metadata === undefined ? {} : { metadata: environmentInput.metadata }),
    capabilities: args.capabilities,
    ...(args.contextTransferReceipt === undefined ? {} : { contextTransferReceipt: args.contextTransferReceipt }),
    ...(environmentInput.name ? { name: environmentInput.name } : {}),
    status: async (statusOptions) => {
      statusOptions?.signal?.throwIfAborted();
      return destroyed ? "stopped" : "running";
    },
    stream,
    async dispatch(turn) {
      if (destroyed) throw new Error("cli-bridge environment is destroyed");
      assertCliBridgeTurnAllowed(args.allowDispatch, "environment.dispatch()");
      if (
        args.selectedModel !== undefined &&
        (args.capabilities.retainedControl !== undefined || args.acceptedContextTransfer !== undefined)
      ) {
        assertCliBridgeTurnModel(
          options,
          environmentInput,
          turn,
          args.selectedModel,
        );
      }
      assertCliBridgeTurnControls(args.capabilities, turn.interactions, turn.toolChoice);
      const prepared = prepareCliBridgeRun(
        options,
        environmentInput,
        turn,
        providerName,
        environmentId,
        useNativeRetainedTransport,
        args.acceptedContextTransfer,
      );
      return dispatchCliBridgeTurn(
        options,
        environmentInput,
        prepared,
        transport,
        providerName,
        runs,
        sessions,
        nativeSessions,
        useNativeRetainedTransport,
      );
    },
    session(id, sessionOptions) {
      sessionOptions?.signal?.throwIfAborted();
      // A terminal run is observed on the terminal routes; a structured run reference never has its form.
      if (interactive && isCliBridgeTerminalRunRef(sessionOptions?.controlRef)) {
        if (destroyed) throw new Error("cli-bridge environment is destroyed");
        return createCliBridgeTerminalObserver({
          options,
          transport,
          providerName,
          environmentId,
          sessionId: id,
          controlRef: sessionOptions!.controlRef!,
          readers,
          isDestroyed: () => destroyed,
        });
      }
      return createCliBridgeSession({
        id,
        providerName,
        options,
        environmentInput,
        environmentId,
        transport,
        runs,
        sessions,
        readers,
        nativeSessions,
        allowPrompt: args.allowDispatch,
        requestedControlRef: sessionOptions?.controlRef,
        isDestroyed: () => destroyed,
        usageLog,
        capabilities: args.capabilities,
        interactionsEnabled: respondToInteraction !== undefined,
        useNativeRetainedTransport,
        steerReceipts: useNativeSession ? steerReceipts : undefined,
        selectedModel: args.selectedModel,
        acceptedContextTransfer: args.acceptedContextTransfer,
      });
    },
    ...(respondToInteraction ? { respondToInteraction } : {}),
    ...(interactive
      ? {
          startInteractive: interactive.start,
          interactive: interactive.get,
        }
      : {}),
    ...(args.capabilities.observation
      ? {
          async observe(observeOptions): Promise<AgentEnvironmentObservation> {
            observeOptions?.signal?.throwIfAborted();
            return observeCliBridgeEnvironment({
              options,
              provider: providerName,
              environmentId,
              destroyed,
              usageLog,
            });
          },
        }
      : {}),
    placement: async (placementOptions) => {
      placementOptions?.signal?.throwIfAborted();
      return {
        kind: options.defaultExecution?.kind === "sandbox" ? "sandbox" : "local",
        providerMetadata: { baseUrl: options.baseUrl },
      };
    },
    async destroy(destroyOptions) {
      if (closePromise) return closePromise;
      destroyOptions?.signal?.throwIfAborted();
      destroyed = true;
      let cleanupConfirmed = false;
      const attempt = (async (): Promise<void | AgentEnvironmentDestroyResult> => {
        // The caller of a single cancel asked whether that run stopped, so there the missing proof is
        // an error. Closing the environment has its own work to finish, and says which run is unproven.
        const unproven: AgentExactRunControlRef[] = [];
        // A rejected close has no result. Keep its recovery references alongside the failures.
        const checkFailures = (failures: unknown[], message: string) => {
          if (!failures.length) return;
          if (unproven.length) throw new CliBridgeEnvironmentCloseError(failures, message, unproven);
          if (failures.length === 1) throw failures[0];
          throw new AggregateError(failures, message);
        };
        if (args.cancelRunsOnDestroy) {
          const cancellations = await Promise.allSettled(
            Array.from(runs.values()).map(async (run) => {
              const snapshot = await cancelCliBridgeRun(
                options,
                transport,
                run,
                destroyOptions?.signal,
              );
              if (runs.get(run.id) === run) runs.delete(run.id);
              return snapshot;
            }),
          );
          const failures = cancellations.flatMap((result) => {
            if (result.status === "fulfilled") return [];
            if (!(result.reason instanceof CliBridgeCancellationUnprovenError)) return [result.reason];
            unproven.push(result.reason.controlRef);
            return [];
          });
          checkFailures(failures, "cli-bridge environment cancellation failed");
        }
        // A replay reader can bind a control reference without owning the runner.
        // Only a fresh native session and its exact terminal run permit this close.
        if (args.cancelRunsOnDestroy && options.closeNativeSessionsOnDestroy === true) {
          // One session that cannot be closed keeps no other one open. The caller can destroy again:
          // a session that is closed by then answers without a second close.
          const failures: unknown[] = [];
          for (const [id, pending] of nativeSessions) {
            try {
              if (!(await pending).created) continue;
              const control = sessions.get(id)?.current.controlRef;
              if (control) await closeExactCliBridgeSession(options, control, destroyOptions?.signal);
            } catch (error) {
              destroyOptions?.signal?.throwIfAborted();
              // Only a confirmed session close can repeat a cancellation's uncertain outcome.
              // A failed close still needs a retry, even for that same run.
              if (error instanceof CliBridgeSessionCloseUnprovenError) {
                if (!unproven.some((run) => run.runId === error.controlRef.runId)) unproven.push(error.controlRef);
              } else failures.push(error);
            }
          }
          checkFailures(failures, "cli-bridge environment session close failed");
        }
        cleanupConfirmed = true;
        args.onDestroyed?.();
        for (const reader of readers) {
          reader.abort(
            new DOMException("cli-bridge environment was destroyed", "AbortError"),
          );
        }
        await transport.close();
        sessions.clear();
        nativeSessions.clear();
        runs.clear();
        if (unproven.length > 0) return { agentMayStillBeRunning: unproven };
      })();
      closePromise = attempt;
      try {
        return await attempt;
      } catch (error) {
        closePromise = undefined;
        if (!cleanupConfirmed) destroyed = false;
        throw error;
      }
    },
  } satisfies CliBridgeEnvironment;
}

interface CreateCliBridgeSessionArgs {
  readonly acceptedContextTransfer?: ContextTransferRequest;
  readonly id: string;
  readonly providerName: string;
  readonly options: CliBridgeProviderOptions;
  readonly environmentInput: CreateAgentEnvironmentInput;
  readonly environmentId: string;
  readonly transport: CliBridgeTransport;
  readonly runs: Map<string, CliBridgeRun>;
  readonly sessions: Map<string, CliBridgeSessionState>;
  readonly readers: Set<AbortController>;
  readonly nativeSessions: CliBridgeNativeSessionCache;
  readonly allowPrompt: boolean;
  readonly requestedControlRef?: AgentRunControlRef;
  readonly isDestroyed: () => boolean;
  readonly usageLog: ExecutionUsageLog;
  readonly capabilities: AgentEnvironmentCapabilities;
  readonly interactionsEnabled: boolean;
  readonly useNativeRetainedTransport: boolean;
  /** Present exactly when the route proves a native session, which is what steering reaches. */
  readonly steerReceipts: CliBridgeSteerReceipts | undefined;
  readonly selectedModel?: string;
}

function createCliBridgeSession(args: CreateCliBridgeSessionArgs): AgentSession {
  const requestedControlRef = args.requestedControlRef === undefined
    ? undefined
    : exactControlRefForSession(
        args.requestedControlRef,
        args.providerName,
        args.environmentId,
        args.id,
      );
  if (requestedControlRef) {
    const current = args.sessions.get(args.id)?.current;
    if (current) {
      assertRunMatchesControlRef(current, requestedControlRef);
      const indexed = args.runs.get(requestedControlRef.runId);
      if (indexed) assertRunMatchesControlRef(indexed, requestedControlRef);
      else args.runs.set(current.id, current);
    } else {
      const existing = args.runs.get(requestedControlRef.runId);
      if (existing) {
        assertRunMatchesControlRef(existing, requestedControlRef);
        args.sessions.set(args.id, { id: args.id, current: existing });
      } else {
        const reconstructed = runFromControlRef(requestedControlRef);
        args.runs.set(reconstructed.id, reconstructed);
        args.sessions.set(args.id, { id: args.id, current: reconstructed });
      }
    }
  }
  const currentRun = (): CliBridgeRun | undefined => {
    if (args.isDestroyed()) throw new Error("cli-bridge environment is destroyed");
    return args.sessions.get(args.id)?.current;
  };
  const requireCurrentRun = (): CliBridgeRun => {
    const run = currentRun();
    if (!run) throw new Error(`cli-bridge session "${args.id}" has no run`);
    return run;
  };
  const respondToInteraction = args.interactionsEnabled
    ? cliBridgeInteractionResponder({
        sessionId: args.id,
        options: args.options,
        transport: args.transport,
        providerName: args.providerName,
        environmentId: args.environmentId,
      })
    : undefined;
  const steerReceipts = args.steerReceipts;

  return {
    id: args.id,
    get controlRef() {
      return currentRun()?.controlRef;
    },
    async status(statusOptions): Promise<AgentSessionStatus | null> {
      const run = currentRun();
      if (!run) return null;
      const snapshot = await getCliBridgeRun(
        args.options,
        args.transport,
        run,
        undefined,
        statusOptions?.signal,
      );
      if (!snapshot) return null;
      return agentSessionStatusFromRun(snapshot);
    },
    async *events(eventOptions): AsyncIterable<AgentEnvironmentEvent> {
      const run = requireCurrentRun();
      yield* streamCliBridgeSessionEvents(
        args.options,
        args.environmentInput,
        args.providerName,
        run,
        args.transport,
        args.runs,
        args.readers,
        eventOptions,
      );
    },
    async result(resultOptions): Promise<AgentTurnResult> {
      const run = requireCurrentRun();
      const result = await collectCliBridgeTurnResult(
        streamCliBridgeSessionEvents(
          args.options,
          args.environmentInput,
          args.providerName,
          run,
          args.transport,
          args.runs,
          args.readers,
          { since: "0", signal: resultOptions?.signal },
        ),
        run,
        args.options,
        args.transport,
        resultOptions?.signal,
      );
      args.usageLog.record(run.executionId, result.usage ?? "incomplete");
      return result;
    },
    async prompt(input: AgentTurnInput): Promise<AgentTurnResult> {
      assertCliBridgeTurnAllowed(args.allowPrompt, "session.prompt()");
      if (input.sessionId && input.sessionId !== args.id) {
        throw new Error(
          `cli-bridge session "${args.id}" cannot prompt session "${input.sessionId}"`,
        );
      }
      if (
        args.selectedModel !== undefined &&
        (args.capabilities.retainedControl !== undefined || args.acceptedContextTransfer !== undefined)
      ) {
        assertCliBridgeTurnModel(
          args.options,
          args.environmentInput,
          input,
          args.selectedModel,
        );
      }
      assertCliBridgeTurnControls(args.capabilities, input.interactions, input.toolChoice);
      const prepared = prepareCliBridgeRun(
        args.options,
        args.environmentInput,
        {
          ...input,
          sessionId: args.id,
        },
        args.providerName,
        args.environmentId,
        args.useNativeRetainedTransport,
        args.acceptedContextTransfer,
      );
      const result = await collectCliBridgeTurnResult(
        streamTrackedCliBridgeTurn(
          args.options,
          args.environmentInput,
          args.providerName,
          prepared,
          args.transport,
          args.runs,
          args.sessions,
          args.readers,
          args.nativeSessions,
          args.useNativeRetainedTransport,
        ),
        prepared.run,
        args.options,
        args.transport,
        input.signal,
      );
      args.usageLog.record(prepared.run.executionId, result.usage ?? "incomplete");
      return { ...result, sessionId: args.id };
    },
    async cancel(cancelOptions): Promise<void> {
      const run = requireCurrentRun();
      await cancelCliBridgeRun(
        args.options,
        args.transport,
        run,
        cancelOptions?.signal,
      );
    },
    async cancelRun(request, cancelOptions): Promise<AgentRunCancellationAcknowledgement> {
      const run = requireCurrentRun();
      return cancelExactCliBridgeRun(
        args.options,
        args.transport,
        run,
        request,
        cancelOptions?.signal,
      );
    },
    ...(supportsCliBridgeNativeContinuation(args.capabilities)
      ? {
          async contextBoundary(boundaryOptions?: { signal?: AbortSignal }) {
            return readCliBridgeNativeContextBoundary(
              args.options,
              args.providerName,
              args.transport,
              requireCurrentRun(),
              boundaryOptions?.signal,
            );
          },
          async continueNative(
            request: NativeContextContinuationRequest,
            continuationOptions: AgentNativeContextContinuationOptions,
          ): Promise<AgentNativeContextContinuationResult> {
            const result = await continueCliBridgeNative(
              args.options,
              args.providerName,
              args.transport,
              requireCurrentRun(),
              request,
              continuationOptions,
              args.runs,
              supportsCliBridgeNativeAdmissionControl(args.capabilities),
            );
            if ("result" in result) {
              args.usageLog.record(result.controlRef.executionId, result.result.usage ?? "incomplete");
            }
            return result;
          },
        }
      : {}),
    ...(steerReceipts
      ? {
          async steerRun(
            request: AgentRunSteerRequest,
            steerOptions?: { signal?: AbortSignal },
          ): Promise<AgentRunSteerAcknowledgement> {
            return steerCliBridgeRun(
              args.options,
              args.transport,
              requireCurrentRun(),
              request,
              steerReceipts,
              steerOptions?.signal,
            );
          },
        }
      : {}),
    ...(respondToInteraction ? { respondToInteraction } : {}),
  };
}
