import { randomUUID } from "node:crypto";
import { AgentTurnInputSchema } from "@tangle-network/agent-interface";
import {
  AgentExactRunControlRefSchema,
  AgentRunModelChangeCapabilitySchema,
  AgentRunModelChangeRequestSchema,
  AgentRunModelChangeAcknowledgementSchema,
  agentRunModelChangeAcknowledgementMatchesRequest,
  AgentRunSteerRequestSchema,
  AgentRunSteerAcknowledgementSchema,
  agentRunSteerAcknowledgementMatchesRequest,
  AgentRunCancellationAcknowledgementSchema,
  AgentRunCancellationRequestSchema,
  agentRunCancellationAcknowledgementMatchesRequest,
} from "@tangle-network/agent-interface";
import type {
  AgentEnvironmentEvent,
  AgentSession,
  AgentSessionStatus,
  AgentTurnInput,
  AgentTurnResult,
} from "@tangle-network/agent-interface/environment-provider";
import type {
  AgentExactRunControlRef,
  AgentRunCancellationAcknowledgement,
  AgentRunCancellationRequest,
  AgentRunControlRef,
} from "@tangle-network/agent-interface";
import {
  NativeContextContinuationRequestSchema,
  nativeContextContinuationTurnDigest,
} from "@tangle-network/agent-interface";
import type {
  AgentNativeContextContinuationOptions,
  AgentNativeContextContinuationResult,
  NativeContextBoundaryProof,
  NativeContextContinuationRequest,
} from "@tangle-network/agent-interface";
import type { SandboxEvent, PromptOptions } from "@tangle-network/sandbox";
import type { TangleDispatch } from "./tangle-environment-dispatch.js";
import type { TangleTurnPrompt } from "./tangle-turn-attachments.js";
import type { SandboxSessionLike } from "./tangle-types.js";
import type { ExecutionUsageLog } from "./tangle-usage-log.js";
import { createStepUsageFold } from "./tangle-step-usage.js";
import {
  carriedSessionIds,
  environmentEventFromSandboxEvent,
  exactReplayRefusalCheck,
  isSandboxConnectionMarker,
  sandboxEventIdentity,
} from "./tangle-events.js";
import {
  agentTurnResultFromPromptRecord,
  promptFromTurnInput,
  promptOptionsFromTurnInput,
  validatedSandboxPromptResult,
} from "./tangle-prompt.js";
import {
  retainedSessionControlRef,
  resolveRetainedSessionControlRef,
  sameRunControlRef,
  sessionPromptExecutionId,
} from "./tangle-session-control.js";
import {
  executionBoundSessionStatus,
  sessionStatusFromUnknown,
} from "./tangle-environment-values.js";
import {
  awaitWithSignal,
  boundedIdentifier,
} from "./tangle-contract-safety.js";
import { assertOptionKeys } from "./tangle-environment-validation.js";
import { tangleInteractionResponder } from "./tangle-interaction-response.js";
import {
  hasReplayPayload,
  interruptExecutionAfterAbort,
  sessionPromptRequestDigest,
} from "./tangle-environment-control.js";

type ExactExecutionEventStream = (options: {
  sessionId: string;
  executionId: string;
  since?: string;
  signal?: AbortSignal;
  controlRef?: AgentExactRunControlRef;
}) => AsyncIterable<SandboxEvent>;

/** Compose exact session control, replay, prompt preparation and usage. */
export function sandboxSessionAsAgentSession(
  session: SandboxSessionLike,
  controlRef: AgentRunControlRef | undefined,
  provider: string,
  environmentId: string,
  dispatch: TangleDispatch | undefined,
  exactExecutionEvents: ExactExecutionEventStream | undefined,
  retainedControl: boolean,
  interactionResponses: boolean,
  usageLog?: ExecutionUsageLog,
  nativeContinuation = false,
  beforePrompt?: (input: AgentTurnInput) => AgentTurnInput | void | Promise<AgentTurnInput | void>,
  onExecution?: (executionId: string) => void,
  prepareOptions: (options: PromptOptions) => Promise<PromptOptions> = async (options) => options,
  outputSchemaDigest?: string,
  backendType?: string,
  resolvePrompt: TangleTurnPrompt = async (input) => promptFromTurnInput(input),
  allowSteer = true,
): AgentSession {
  const measured = (
    executionId: string | undefined,
    result: AgentTurnResult,
  ): AgentTurnResult => {
    usageLog?.record(executionId, result.usage);
    return result;
  };
  let activeControlRef: AgentExactRunControlRef | undefined = controlRef === undefined
    ? undefined
    : resolveRetainedSessionControlRef(controlRef, session.id, provider, environmentId);
  if (activeControlRef !== undefined) onExecution?.(activeControlRef.executionId);
  const respondToInteraction =
    interactionResponses && typeof session.respondToInteraction === "function"
      ? tangleInteractionResponder({
          session,
          sessionId: session.id,
          environmentId,
        })
      : undefined;
  const steerRun = retainedControl && allowSteer ? session.steerRun?.bind(session) : undefined;
  const changeRunModel = retainedControl ? session.changeRunModel?.bind(session) : undefined;
  function assertActiveTarget(run: AgentExactRunControlRef) {
    if (!activeControlRef || !sameRunControlRef(run, activeControlRef)) {
      throw new Error("Tangle steer targets a different native execution");
    }
  }
  const cancelRunMethod = retainedControl ? session.cancelRun : undefined;
  const cancelRun = typeof cancelRunMethod === "function"
    ? async (
        request: AgentRunCancellationRequest,
        options?: { signal?: AbortSignal },
      ): Promise<AgentRunCancellationAcknowledgement> => {
        assertOptionKeys(options, ["signal"], "Tangle exact session cancellation");
        const exactRequest = AgentRunCancellationRequestSchema.parse(request);
        const expectedRun = activeControlRef;
        if (expectedRun === undefined) {
          throw new Error(
            "Tangle exact session cancellation requires an exact run control reference",
          );
        }
        if (!sameRunControlRef(exactRequest.run, expectedRun)) {
          throw new Error(
            "Tangle exact session cancellation targets another run, session, execution, or request",
          );
        }
        options?.signal?.throwIfAborted();
        const acknowledgement = await awaitWithSignal(
          cancelRunMethod.call(
            session,
            exactRequest,
            options?.signal ? { signal: options.signal } : undefined,
          ),
          options?.signal,
        );
        options?.signal?.throwIfAborted();
        const exactAcknowledgement =
          AgentRunCancellationAcknowledgementSchema.parse(acknowledgement);
        if (
          !agentRunCancellationAcknowledgementMatchesRequest(
            exactRequest,
            exactAcknowledgement,
          ) ||
          !sameRunControlRef(exactAcknowledgement.run, expectedRun)
        ) {
          throw new Error(
            "Tangle exact session cancellation returned an acknowledgement for another run, session, execution, or request",
          );
        }
        return exactAcknowledgement;
      }
    : undefined;
  const { contextBoundary, continueNative } = nativeSessionContinuation(session,
    () => activeControlRef, (input) => agentSession.prompt(input));
  const agentSession: AgentSession = {
    id: session.id,
    get controlRef(): AgentRunControlRef | undefined {
      return activeControlRef === undefined ? undefined : { ...activeControlRef };
    },
    async status(options?: { signal?: AbortSignal }): Promise<AgentSessionStatus | null> {
      assertOptionKeys(options, ["signal"], "Tangle session status");
      const status = await awaitWithSignal(session.status(options), options?.signal);
      options?.signal?.throwIfAborted();
      if (!status) return null;
      const expectedExecutionId = activeControlRef?.executionId;
      // Sandbox reports session-wide status. With an exact control reference,
      // the answer is only valid when the payload binds to that execution.
      if (expectedExecutionId !== undefined) {
        return executionBoundSessionStatus(status, expectedExecutionId);
      }
      return sessionStatusFromUnknown((status as { status?: unknown }).status);
    },
    async *events(options?: { since?: string; executionId?: string; signal?: AbortSignal }): AsyncIterable<AgentEnvironmentEvent> {
      assertOptionKeys(options, ["since", "executionId", "signal"], "Tangle session events");
      if (options?.since !== undefined) boundedIdentifier(options.since, "Tangle event cursor");
      if (options?.executionId !== undefined) boundedIdentifier(options.executionId, "Tangle execution id");
      if (options?.executionId !== undefined && activeControlRef?.executionId !== options.executionId) {
        throw new Error("Tangle replay executionId conflicts with the control reference");
      }
      const executionId = activeControlRef?.executionId ?? options?.executionId;
      if (options?.since !== undefined && executionId === undefined) {
        throw new Error("Tangle cursor replay requires an exact executionId from its control reference");
      }
      options?.signal?.throwIfAborted();
      const seenEventIds = new Set<string>();
      const useExactExecutionStream =
        exactExecutionEvents !== undefined && executionId !== undefined;
      const streamControlRef = useExactExecutionStream ? activeControlRef : undefined;
      // Only the exact replay without a cursor starts at the execution's first
      // frame. A cursor replay and the session's live tail both miss earlier
      // steps, so neither can report the execution's running total.
      const stepUsage =
        useExactExecutionStream && options?.since === undefined
          ? createStepUsageFold()
          : undefined;
      const iterator = (useExactExecutionStream
        ? exactExecutionEvents({
            sessionId: session.id,
            executionId,
            ...(options?.since !== undefined ? { since: options.since } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(streamControlRef ? { controlRef: streamControlRef } : {}),
          })
        : session.events({
            ...(options?.since !== undefined ? { since: options.since } : {}),
            ...(executionId !== undefined ? { executionId } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
          }))[Symbol.asyncIterator]();
      const checkReplayRefusal = useExactExecutionStream
        ? exactReplayRefusalCheck()
        : undefined;
      let completed = false;
      try {
        while (true) {
          const next = await awaitWithSignal(iterator.next(), options?.signal);
          if (next.done) {
            completed = true;
            break;
          }
          options?.signal?.throwIfAborted();
          checkReplayRefusal?.(next.value);
          if (isSandboxConnectionMarker(next.value)) {
            const markerIdentity = sandboxEventIdentity(next.value);
            if (
              executionId !== undefined &&
              markerIdentity.executionId !== undefined &&
              markerIdentity.executionId !== executionId
            ) {
              throw new Error(
                "Tangle exact session connection identified a different executionId",
              );
            }
            // Every position that names a session on the marker names the
            // session the stream was opened for. The marker carries no native
            // id, so no position is exempt.
            for (const carried of carriedSessionIds(markerIdentity)) {
              if (carried !== session.id) {
                throw new Error(
                  "Tangle exact session connection identified a different sessionId",
                );
              }
            }
            continue;
          }
          const converted = environmentEventFromSandboxEvent(next.value, {
            executionId,
            sessionId: session.id,
            ...(useExactExecutionStream ? { streamBound: true } : {}),
            ...(streamControlRef ? { controlRef: streamControlRef } : {}),
            ...(outputSchemaDigest === undefined ? {} : { outputSchemaDigest }),
            ...(backendType === undefined ? {} : { backendType }),
          });
          // Id-less frames have no replay-buffer position: deliver without moving the cursor.
          // `stream.terminal` reuses the last delivered id as its position (Sandbox SDK
          // `isDuplicateDelivery` exempts it); never drop it here (#892 / runtime#3037).
          if (converted.id !== undefined && converted.type !== "stream.terminal") {
            if (seenEventIds.has(converted.id)) continue;
            seenEventIds.add(converted.id);
          }
          options?.signal?.throwIfAborted();
          yield stepUsage?.observe(converted) ?? converted;
        }
      } finally {
        if (!completed) {
          void Promise.resolve(iterator.return?.()).catch(() => undefined);
        }
      }
      options?.signal?.throwIfAborted();
    },
    async result(options?: { signal?: AbortSignal }): Promise<AgentTurnResult> {
      assertOptionKeys(options, ["signal"], "Tangle session result");
      const expectedExecutionId = activeControlRef?.executionId;
      if (expectedExecutionId === undefined) throw new Error("Tangle session result requires an exact executionId from its control reference");
      const result = await awaitWithSignal(session.result({ executionId: expectedExecutionId, signal: options?.signal }), options?.signal);
      options?.signal?.throwIfAborted();
      const resultRecord = validatedSandboxPromptResult(result);
      if (resultRecord.executionId !== expectedExecutionId) throw new Error("Tangle session result did not confirm its exact executionId");
      return measured(
        expectedExecutionId,
        agentTurnResultFromPromptRecord(resultRecord, {
          sessionId: session.id,
          controlRef: activeControlRef,
        }),
      );
    },
    prompt: sessionPrompt(session, provider, environmentId, dispatch, beforePrompt, onExecution,
      measured, prepareOptions, resolvePrompt, () => activeControlRef, (ref) => { activeControlRef = ref; }),
    async cancel(options?: { signal?: AbortSignal }): Promise<void> {
      assertOptionKeys(options, ["signal"], "Tangle session cancel");
      const executionId = activeControlRef?.executionId;
      if (executionId === undefined) throw new Error("Tangle session cancellation requires an exact executionId from its control reference");
      options?.signal?.throwIfAborted();
      const result = await awaitWithSignal(session.interrupt({ executionId, signal: options?.signal }), options?.signal);
      options?.signal?.throwIfAborted();
      if (result.cancelled !== true) throw new Error("Tangle sandbox did not confirm cancellation");
    },
    ...(retainedControl ? {
      async modelChangeCapability(run, options) {
        assertOptionKeys(options, ["signal"], "Tangle model change capability");
        const exact = AgentExactRunControlRefSchema.parse(run);
        if (!activeControlRef || !sameRunControlRef(exact, activeControlRef)) return undefined;
        options?.signal?.throwIfAborted();
        const status = await awaitWithSignal(session.status(options), options?.signal);
        options?.signal?.throwIfAborted();
        if (!status || typeof status !== "object" || !("modelChange" in status) ||
          !sameRunControlRef(exact, activeControlRef) ||
          executionBoundSessionStatus(status, exact.executionId) === "unknown") return undefined;
        const capability = AgentRunModelChangeCapabilitySchema.safeParse(status.modelChange);
        return capability.success && sameRunControlRef(capability.data.run, exact)
          ? capability.data : undefined;
      },
    } satisfies Pick<AgentSession, "modelChangeCapability"> : {}),
    ...(changeRunModel ? {
      async changeRunModel(request, options) {
        assertOptionKeys(options, ["signal"], "Tangle model change");
        const exact = AgentRunModelChangeRequestSchema.parse(request);
        assertActiveTarget(exact.run);
        options?.signal?.throwIfAborted();
        const ack = AgentRunModelChangeAcknowledgementSchema.parse(
          await awaitWithSignal(changeRunModel(exact, options), options?.signal),
        );
        if (!agentRunModelChangeAcknowledgementMatchesRequest(exact, ack)) {
          throw new Error("Tangle model change acknowledgement does not match its request");
        }
        return ack;
      },
    } satisfies Pick<AgentSession, "changeRunModel"> : {}),
    ...(steerRun ? {
      async steerRun(request, options) {
        assertOptionKeys(options, ["signal"], "Tangle session steer");
        const exact = AgentRunSteerRequestSchema.parse(request);
        assertActiveTarget(exact.run);
        options?.signal?.throwIfAborted();
        const acknowledgement = AgentRunSteerAcknowledgementSchema.parse(
          await awaitWithSignal(steerRun(exact, options), options?.signal),
        );
        if (!agentRunSteerAcknowledgementMatchesRequest(exact, acknowledgement)) {
          throw new Error("Tangle steer acknowledgement does not match its request");
        }
        return acknowledgement;
      },
    } satisfies Pick<AgentSession, "steerRun"> : {}),
    ...(cancelRun ? { cancelRun } : {}),
    ...(respondToInteraction ? { respondToInteraction } : {}),
    ...(nativeContinuation ? { contextBoundary, continueNative } : {}),
  };
  return agentSession;
}

function nativeSessionContinuation(
  session: SandboxSessionLike, getControlRef: () => AgentExactRunControlRef | undefined,
  prompt: AgentSession["prompt"],
): Pick<AgentSession, "contextBoundary" | "continueNative"> {
  // Operation identity makes continuation retries idempotent without redispatch.
  const nativeOperations = new Map<
    string,
    {
      requestDigest: NativeContextContinuationRequest["requestDigest"];
      outcome: AgentNativeContextContinuationResult;
    }
  >();
  const currentBoundary = (): NativeContextBoundaryProof | null => {
    const activeControlRef = getControlRef();
    if (activeControlRef === undefined) return null;
    return {
      runId: activeControlRef.runId,
      provider: activeControlRef.provider,
      environmentId: activeControlRef.environmentId,
      sessionId: activeControlRef.sessionId,
      executionId: activeControlRef.executionId,
      requestDigest: activeControlRef.requestDigest,
      // A competing turn moves this boundary and refuses the stale continuation.
      boundary: { kind: "revision", revision: activeControlRef.executionId },
      observedAt: new Date().toISOString(),
    };
  };
  const contextBoundary = async (
    options?: { signal?: AbortSignal },
  ): Promise<NativeContextBoundaryProof | null> => {
    assertOptionKeys(options, ["signal"], "Tangle native context boundary");
    options?.signal?.throwIfAborted();
    return currentBoundary();
  };
  const continueNative = async (
    request: NativeContextContinuationRequest,
    continuationOptions: AgentNativeContextContinuationOptions,
  ): Promise<AgentNativeContextContinuationResult> => {
    const exactRequest = NativeContextContinuationRequestSchema.parse(request);
    if (
      nativeContextContinuationTurnDigest(continuationOptions.turn) !==
      exactRequest.turnDigest
    ) {
      throw new Error(
        "Tangle native continuation turn does not match its request digest",
      );
    }
    if (continuationOptions.onAdmission !== undefined) {
      throw new Error(
        "Tangle native continuation does not advertise early admission control",
      );
    }
    continuationOptions.signal?.throwIfAborted();
    // Check replay before current-run binding: a successful continuation advanced it.
    const prior = nativeOperations.get(exactRequest.operationId);
    if (prior !== undefined) {
      if (prior.requestDigest === exactRequest.requestDigest) {
        return {
          ...prior.outcome,
          acknowledgement: { ...prior.outcome.acknowledgement, status: "replayed" },
        } as AgentNativeContextContinuationResult;
      }
      return {
        acknowledgement: {
          operationId: exactRequest.operationId,
          requestDigest: exactRequest.requestDigest,
          status: "conflict",
          historyMessagesSent: 0,
          existingRequestDigest: prior.requestDigest,
        },
      };
    }
    const expectedRun = getControlRef();
    if (expectedRun === undefined) {
      throw new Error(
        "Tangle native continuation requires an exact run control reference",
      );
    }
    if (!sameRunControlRef(exactRequest.run, expectedRun)) {
      throw new Error("Tangle native continuation targets another retained run");
    }
    const actual = currentBoundary();
    const expected = exactRequest.expectedBoundary.boundary;
    const boundaryMatches =
      actual !== null &&
      actual.boundary.kind === "revision" &&
      expected.kind === "revision" &&
      actual.boundary.revision === expected.revision;
    if (!boundaryMatches) {
      return {
        acknowledgement: {
          operationId: exactRequest.operationId,
          requestDigest: exactRequest.requestDigest,
          status: "boundary_mismatch",
          historyMessagesSent: 0,
          ...(actual === null ? {} : { actualBoundary: actual }),
        },
      };
    }
    const turn = continuationOptions.turn;
    // Reuse prompt identity, control binding and usage recording.
    const result = await prompt({
      ...(turn.prompt === undefined ? {} : { prompt: turn.prompt }),
      ...(turn.parts === undefined ? {} : { parts: turn.parts }),
      ...(turn.model === undefined ? {} : { model: turn.model }),
      ...(turn.context === undefined ? {} : { context: turn.context }),
      ...(turn.providerOptions === undefined
        ? {}
        : { providerOptions: turn.providerOptions }),
      sessionId: session.id,
      turnId: exactRequest.operationId,
      ...(continuationOptions.timeoutMs === undefined
        ? {}
        : { timeoutMs: continuationOptions.timeoutMs }),
      ...(continuationOptions.signal === undefined
        ? {}
        : { signal: continuationOptions.signal }),
    });
    const controlRef = getControlRef();
    if (controlRef === undefined || sameRunControlRef(controlRef, expectedRun)) {
      throw new Error(
        "Tangle native continuation did not advance the run control reference",
      );
    }
    const outcome: AgentNativeContextContinuationResult = {
      acknowledgement: {
        operationId: exactRequest.operationId,
        requestDigest: exactRequest.requestDigest,
        status: "accepted",
        historyMessagesSent: 0,
        actualBoundary: actual,
      },
      result,
      controlRef: { ...controlRef },
    };
    nativeOperations.set(exactRequest.operationId, {
      requestDigest: exactRequest.requestDigest,
      outcome,
    });
    return outcome;
  };
  return { contextBoundary, continueNative };
}

function sessionPrompt(
  session: SandboxSessionLike, provider: string, environmentId: string,
  dispatch: TangleDispatch | undefined,
  beforePrompt: ((input: AgentTurnInput) => AgentTurnInput | void | Promise<AgentTurnInput | void>) | undefined,
  onExecution: ((executionId: string) => void) | undefined,
  measured: (executionId: string | undefined, result: AgentTurnResult) => AgentTurnResult,
  prepareOptions: (options: PromptOptions) => Promise<PromptOptions>,
  resolvePrompt: TangleTurnPrompt,
  getControlRef: () => AgentExactRunControlRef | undefined,
  setControlRef: (ref: AgentExactRunControlRef) => void,
): AgentSession["prompt"] {
  let promptInFlight = false;
  return async (input) => {
    const activeControlRef = getControlRef();
    AgentTurnInputSchema.parse(input);
    input.signal?.throwIfAborted();
    if (promptInFlight) {
      throw new Error("Tangle session already has a prompt in flight");
    }
    promptInFlight = true;
    try {
      if (input.sessionId !== undefined && input.sessionId !== session.id) {
        throw new Error("Tangle sessionId conflicts with this session");
      }
      input = await beforePrompt?.({ ...input, sessionId: session.id }) ?? input;
      input.signal?.throwIfAborted();
      const requestedControlRef = resolveRetainedSessionControlRef(
        input.controlRef,
        session.id,
        provider,
        environmentId,
      );
      if (
        activeControlRef &&
        requestedControlRef &&
        !sameRunControlRef(activeControlRef, requestedControlRef)
      ) {
        throw new Error("Tangle prompt control reference conflicts with this session");
      }
      if (
        requestedControlRef?.executionId !== undefined &&
        input.executionId !== undefined &&
        requestedControlRef.executionId !== input.executionId
      ) {
        throw new Error("Tangle executionId conflicts with the control reference");
      }
      if (input.detach === true && input.lastEventId === undefined) {
        if (dispatch === undefined) {
          throw new Error(
            "Tangle detached session prompt requires the sandbox dispatch primitive",
          );
        }
        const detachedInput: AgentTurnInput = {
          ...input,
          signal: undefined,
          controlRef: undefined,
          sessionId: session.id,
          detach: true,
          ...(input.turnId === undefined ? { turnId: randomUUID() } : {}),
        };
        // Admission outlives the caller, but nothing is admitted while attachments are delivered.
        const reference = await dispatch(detachedInput, input.signal ? { signal: input.signal } : undefined);
        const nextControlRef = resolveRetainedSessionControlRef(
          reference.controlRef,
          session.id,
          provider,
          environmentId,
        );
        if (nextControlRef === undefined) {
          throw new Error(
            "Tangle detached session dispatch returned no exact control reference",
          );
        }
        // The admission receipt is the durability boundary. Store it before
        // waiting for the result so an aborted caller can reconnect later.
        setControlRef(nextControlRef);
        onExecution?.(nextControlRef.executionId);
        const result = await awaitWithSignal(
          session.result({
            executionId: nextControlRef.executionId,
            ...(input.signal ? { signal: input.signal } : {}),
          }),
          input.signal,
        );
        input.signal?.throwIfAborted();
        const resultRecord = validatedSandboxPromptResult(result);
        if (resultRecord.executionId !== nextControlRef.executionId) {
          throw new Error(
            "Tangle detached session prompt did not confirm its exact executionId",
          );
        }
        return measured(
          nextControlRef.executionId,
          agentTurnResultFromPromptRecord(resultRecord, {
            sessionId: session.id,
            controlRef: nextControlRef,
          }),
        );
      }
      const sourceControlRef = requestedControlRef ?? activeControlRef;
      const replay = input.lastEventId !== undefined;
      if (
        replay &&
        sourceControlRef?.executionId !== undefined &&
        input.executionId !== undefined &&
        input.executionId !== sourceControlRef.executionId
      ) {
        throw new Error("Tangle replay executionId conflicts with the control reference");
      }
      if (replay && sourceControlRef?.requestDigest === undefined) {
        throw new Error(
          "Tangle replay requires an exact request digest from its control reference",
        );
      }
      const requestedExecutionId =
        input.executionId ?? requestedControlRef?.executionId;
      const nonce =
        !replay &&
        input.turnId === undefined &&
        requestedExecutionId === undefined &&
        requestedControlRef === undefined
          ? randomUUID()
          : undefined;
      const baseRequestDigest = sessionPromptRequestDigest(
        input,
        provider,
        environmentId,
        session.id,
        nonce === undefined ? {} : { nonce },
      );
      const executionId = replay
        ? input.executionId ?? sourceControlRef?.executionId
        : requestedExecutionId ?? sessionPromptExecutionId(baseRequestDigest);
      if (executionId === undefined) {
        throw new Error(
          "Tangle session replay requires the exact executionId from its control reference",
        );
      }
      const explicitRequestDigest = sessionPromptRequestDigest(
        input,
        provider,
        environmentId,
        session.id,
        {
          executionId,
          ...(nonce === undefined ? {} : { nonce }),
        },
      );
      if (
        !replay &&
        requestedControlRef?.requestDigest !== undefined &&
        requestedControlRef.requestDigest !== explicitRequestDigest
      ) {
        throw new Error(
          "Tangle prompt request digest conflicts with the control reference",
        );
      }
      if (
        replay &&
        hasReplayPayload(input) &&
        sourceControlRef?.requestDigest !== explicitRequestDigest
      ) {
        throw new Error(
          "Tangle prompt request digest conflicts with the control reference",
        );
      }
      const requestDigest = replay
        ? sourceControlRef?.requestDigest
        : requestedControlRef?.requestDigest ?? explicitRequestDigest;
      if (requestDigest === undefined) {
        throw new Error("Tangle prompt could not establish an exact request digest");
      }
      const targetControlRef = retainedSessionControlRef(
        session.id,
        executionId,
        provider,
        environmentId,
        requestDigest,
        requestedControlRef?.runId,
      );
      const promptInput = replay
        ? {
            ...input,
            sessionId: session.id,
            executionId,
            controlRef: sourceControlRef,
          }
        : {
            ...input,
            sessionId: session.id,
            executionId,
            controlRef: targetControlRef,
          };
      const prompt = await resolvePrompt(input);
      const promptOptions = await prepareOptions(promptOptionsFromTurnInput(promptInput, {
        provider,
        environmentId,
        sessionId: session.id,
      }));
      onExecution?.(executionId);
      try {
        const result = await awaitWithSignal(
          session.prompt(prompt, promptOptions),
          input.signal,
        );
        input.signal?.throwIfAborted();
        const resultRecord = validatedSandboxPromptResult(result);
        if (resultRecord.executionId !== executionId) {
          void interruptExecutionAfterAbort(session, session.id, executionId);
          throw new Error(
            "Tangle session prompt did not confirm its exact executionId",
          );
        }
        setControlRef(targetControlRef);
        return measured(
          executionId,
          agentTurnResultFromPromptRecord(resultRecord, {
            sessionId: session.id,
            controlRef: targetControlRef,
            ...(input.contextTransfer
              ? { contextTransferRequest: input.contextTransfer }
              : {}),
            ...(input.contextTransfer
              ? { contextTransferRequested: true }
              : {}),
          }),
        );
      } catch (error) {
        if (input.signal?.aborted && input.detach !== true) {
          void interruptExecutionAfterAbort(session, session.id, executionId);
        }
        throw error;
      }
    } finally {
      promptInFlight = false;
    }
  };
}
