import { AgentTurnFailureSchema, type AgentTurnFailure } from "./execution-failure.js";
import { z } from "zod";
import { ProxySecretCapabilitiesSchema, ProxySecretParentsSchema, isProxySecretParentsTotal, ProxySecretsSchema, ProxySecretUpdateControlsSchema, type ProxySecretBinding, type ProxySecretCapabilities, type ProxySecretReceipt, type ProxySecretParents } from "./proxy-secrets.js";
import type { AgentRuntimeAttachments } from "./runtime-attachments.js";
import type { AgentEnvironmentLifetime } from "./environment-lifetime.js";
import type { AgentRetainedFileOutputOperation } from "./environment-retained-file.js";
export { AgentRuntimeAttachmentsSchema, type AgentRuntimeAttachments } from "./runtime-attachments.js";
import type { AgentCandidateArtifactPort } from "./agent-candidate.js";
import type { AgentProfile, AgentProfileCapabilities, AgentProfileValidationResult } from "./agent-profile.js";
import { agentProfileSchema } from "./profile-schema.js";
import type { InputPart } from "./parts.js";
import type { StreamEvent } from "./stream-events.js";
import { TokenUsageSchema, type TokenUsage } from "./execution-types.js";
import { InteractionCapabilitiesSchema, RequestedInteractionsSchema, type InteractionAcknowledgement, type InteractionCapabilities, type InteractionResponseCommand, type InteractionStateReader, type RequestedInteractions } from "./interaction.js";
import { ContextTransferReceiptSchema, ContextTransferRequestSchema, NativeContextBoundaryProofSchema, NativeContextContinuationAcknowledgementSchema, NativeContextContinuationRequestSchema, nativeContextContinuationAcknowledgementMatches, type ContextTransferReceipt, type ContextTransferRequest, type ContextTransferResult, type NativeContextBoundaryProof, type NativeContextContinuationRequest, type NativeContextContinuationTurn } from "./portable-context.js";
import {
  AgentExactRunControlRefSchema,
  AgentRunControlRefSchema,
  CanonicalStreamEventSchema,
  type AgentExactRunControlRef,
  type AgentRunCancellationAcknowledgement,
  type AgentRunCancellationRequest,
  type AgentRunModelChangeAcknowledgement,
  type AgentRunModelChangeCapability,
  type AgentRunModelChangeRequest,
  type AgentRunSteerRequest,
  type AgentRunSteerAcknowledgement,
  type AgentRunControlRef,
} from "./runtime-control.js";
import type { AgentWorkspaceBranching, AgentWorkspaceBranchingProvider } from "./workspace-branching.js";
import { AgentProfileCapabilitiesSchema } from "./environment-profile-capabilities.js";
import { boundedEventContentJsonSchema, boundedEventContentRecordSchema, boundedEventContentStringSchema, boundedIdentifierSchema, boundedJsonRecordSchema, boundedStringSchema, CONTRACT_MAX_ARRAY_LENGTH } from "./contract-limits.js";
import { InputPartSchema } from "./portable-context-shared.js";
import type { AgentEnvironmentEgressMode, AgentEnvironmentEgressPolicy, AgentEnvironmentQuery, AgentEnvironmentStatus, AgentEnvironmentSummary, AgentProfileRef, AgentSessionStatus, CheckpointRef, CheckpointRequest, ExecRequest, ExecResult, ForkRequest, PlacementInfo, ResourceRequest, WorkspaceRequest } from "./environment-requests.js";
import type { AgentExactProcessEgressMode, AgentExactProcessProvider } from "./environment-exact-process.js";
import type { AgentEnvironmentObservation } from "./environment-observation.js";
import type {
  AgentInteractiveSession,
  AgentInteractiveSessionRef,
} from "./environment-interactive-control.js";
import type { AgentInteractiveSessionStart } from "./environment-interactive-start.js";
import type { AgentTerminalSession, TerminalAttachRequest, TerminalAttachResult } from "./environment-terminal.js";

export interface AgentTurnInput {
  /** Offer no action tools on this retained turn. Requires retainedControl.toolChoiceNone. */
  toolChoice?: "none";
  /** Exact behavior for this turn, separate from bounded provider metadata. */
  profile?: AgentProfile;
  prompt?: string;
  parts?: InputPart[];
  sessionId?: string;
  model?: string;
  timeoutMs?: number;
  executionId?: string;
  lastEventId?: string;
  turnId?: string;
  detach?: boolean;
  /** Stable coordinates for a retained run when one already exists. */
  controlRef?: AgentRunControlRef;
  /** Admit this independent turn only after this exact predecessor in the same native session. */
  previousRun?: AgentExactRunControlRef;
  /** Approved portable history for a fresh provider session. */
  contextTransfer?: ContextTransferRequest;
  /** Verified same-session continuation; never carries duplicate history. */
  nativeContinuation?: NativeContextContinuationRequest;
  /** Resume an exact native Claude or Codex conversation inside a restored workspace. */
  nativeResume?: {
    harness: "claude-code" | "codex";
    nativeSessionId: string;
    sourceCheckpointId: string;
  };
  context?: Record<string, unknown>;
  /** Interaction kinds the provider may originate for this turn. */
  interactions?: RequestedInteractions;
  signal?: AbortSignal;
  providerOptions?: Record<string, unknown>;
}

export const AgentTurnInputSchema = z.strictObject({
  toolChoice: z.literal("none").optional(),
  profile: agentProfileSchema.optional(),
  // A prompt is what the agent is asked to do, so it is CONTENT: its size is set by the work,
  // not by the protocol. Held to the metadata bound it capped a manager's brief at 16,384
  // characters, which refused a director handing a checker a 27 KB patch to re-verify a measured
  // result (agent-sdk#313). Refusal is still right here — a silently shortened instruction is
  // worse than none — so only the ceiling moves.
  prompt: boundedEventContentStringSchema.optional(),
  parts: z.array(InputPartSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  sessionId: boundedIdentifierSchema.optional(),
  model: boundedIdentifierSchema.optional(),
  timeoutMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  executionId: boundedIdentifierSchema.optional(),
  lastEventId: boundedIdentifierSchema.optional(),
  turnId: boundedIdentifierSchema.optional(),
  detach: z.boolean().optional(),
  controlRef: AgentRunControlRefSchema.optional(),
  previousRun: AgentExactRunControlRefSchema.optional(),
  contextTransfer: ContextTransferRequestSchema.optional(),
  nativeContinuation: NativeContextContinuationRequestSchema.optional(),
  nativeResume: z.strictObject({
    harness: z.enum(["claude-code", "codex"]),
    nativeSessionId: boundedIdentifierSchema,
    sourceCheckpointId: boundedIdentifierSchema,
  }).optional(),
  context: boundedJsonRecordSchema.optional(),
  interactions: RequestedInteractionsSchema.optional(),
  signal: z.custom<AbortSignal>().optional(),
  providerOptions: boundedJsonRecordSchema.optional(),
}) satisfies z.ZodType<AgentTurnInput>;

export interface AgentTurnResult {
  text: string;
  success: boolean;
  error?: string;
  failure?: AgentTurnFailure;
  sessionId?: string;
  usage?: TokenUsage;
  metadata?: Record<string, unknown>;
  events?: AgentEnvironmentEvent[];
  contextTransferReceipt?: ContextTransferReceipt;
}

const AgentEnvironmentEventSchema = z.strictObject({
  type: boundedIdentifierSchema,
  data: boundedEventContentRecordSchema,
  id: boundedIdentifierSchema.optional(),
  normalized: CanonicalStreamEventSchema.optional(),
  usage: TokenUsageSchema.optional(),
  usageMode: z.enum(["delta", "cumulative"]).optional(),
  providerEvent: boundedEventContentJsonSchema.optional(),
}) satisfies z.ZodType<AgentEnvironmentEvent>;

/** Runtime validator for a provider turn returned from durable continuation. */
export const AgentTurnResultSchema = z.strictObject({
  text: boundedEventContentStringSchema,
  success: z.boolean(),
  error: boundedStringSchema.optional(),
  failure: AgentTurnFailureSchema.optional(),
  sessionId: boundedIdentifierSchema.optional(),
  usage: TokenUsageSchema.optional(),
  metadata: boundedJsonRecordSchema.optional(),
  events: z.array(AgentEnvironmentEventSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  contextTransferReceipt: ContextTransferReceiptSchema.optional(),
}) satisfies z.ZodType<AgentTurnResult>;

/** Durable provider result for one digest-bound native continuation. */
export const AgentNativeContextContinuationResultSchema = z.union([
  z
    .strictObject({
      acknowledgement: NativeContextContinuationAcknowledgementSchema.and(
        z.object({ status: z.enum(["accepted", "replayed"]) }),
      ),
      result: AgentTurnResultSchema,
      controlRef: AgentExactRunControlRefSchema,
    })
    .superRefine((outcome, refinement) => {
      if (outcome.result.contextTransferReceipt !== undefined) {
        refinement.addIssue({
          code: "custom",
          path: ["result", "contextTransferReceipt"],
          message: "native continuation cannot return a context transfer receipt",
        });
      }
    }),
  z
    .strictObject({
      acknowledgement: NativeContextContinuationAcknowledgementSchema.and(
        z.object({
          status: z.enum([
            "conflict",
            "boundary_mismatch",
            "unverified",
            "unknown_session",
            "transport_failure",
          ]),
        }),
      ),
    })
    .superRefine((outcome, refinement) => {
      if (
        outcome.acknowledgement.status === "transport_failure" &&
        outcome.acknowledgement.retryable !== true
      ) {
        refinement.addIssue({
          code: "custom",
          path: ["acknowledgement", "retryable"],
          message: "a durable native continuation transport failure must be retryable",
        });
      }
    }),
]);
export type AgentNativeContextContinuationResult = z.infer<typeof AgentNativeContextContinuationResultSchema>;

/** Exact continued-run identity returned after durable admission. */
export const AgentNativeContextContinuationAdmissionSchema = z
  .strictObject({
    phase: z.literal("admitted"),
    acknowledgement: z.strictObject({
      operationId: boundedIdentifierSchema,
      requestDigest: AgentExactRunControlRefSchema.shape.requestDigest,
      historyMessagesSent: z.literal(0),
      actualBoundary: NativeContextBoundaryProofSchema,
    }),
    controlRef: AgentExactRunControlRefSchema,
  })
  .superRefine((admission, refinement) => {
    const source = admission.acknowledgement.actualBoundary;
    const current = admission.controlRef;
    if (
      source.provider !== current.provider ||
      source.environmentId !== current.environmentId ||
      source.sessionId !== current.sessionId
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["controlRef"],
        message: "native continuation admission must stay in the retained session",
      });
    }
  });
export type AgentNativeContextContinuationAdmission = z.infer<
  typeof AgentNativeContextContinuationAdmissionSchema
>;

/** Cross-check one early admission against its exact continuation request. */
export function agentNativeContextContinuationAdmissionMatchesRequest(
  request: NativeContextContinuationRequest,
  admission: AgentNativeContextContinuationAdmission,
): boolean {
  const parsedRequest = NativeContextContinuationRequestSchema.safeParse(request);
  const parsedAdmission = AgentNativeContextContinuationAdmissionSchema.safeParse(admission);
  if (!parsedRequest.success || !parsedAdmission.success) return false;
  const expected = parsedRequest.data;
  const actual = parsedAdmission.data;
  const boundary = actual.acknowledgement.actualBoundary;
  return (
    actual.acknowledgement.operationId === expected.operationId &&
    actual.acknowledgement.requestDigest === expected.requestDigest &&
    boundary.runId === expected.run.runId &&
    boundary.provider === expected.run.provider &&
    boundary.environmentId === expected.run.environmentId &&
    boundary.sessionId === expected.run.sessionId &&
    boundary.executionId === expected.run.executionId &&
    boundary.requestDigest === expected.run.requestDigest
  );
}

/** Runtime-only controls kept outside the digest-bound user turn. */
export interface AgentNativeContextContinuationOptions {
  turn: NativeContextContinuationTurn;
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Receives the exact new run identity after durable admission and before the
   * provider waits for terminal output. Providers call this once only when
   * `nativeContinuation.admissionControl` is true.
   */
  onAdmission?: (controlRef: AgentExactRunControlRef) => void;
}

/** Cross-check a successful native continuation against its retained session. */
export function agentNativeContextContinuationResultMatchesRequest(
  request: NativeContextContinuationRequest,
  outcome: AgentNativeContextContinuationResult,
): boolean {
  const parsedRequest = NativeContextContinuationRequestSchema.safeParse(request);
  const parsedOutcome = AgentNativeContextContinuationResultSchema.safeParse(outcome);
  if (!parsedRequest.success || !parsedOutcome.success) return false;
  const exactOutcome = parsedOutcome.data;
  if (
    exactOutcome.acknowledgement.status !== "accepted" &&
    exactOutcome.acknowledgement.status !== "replayed"
  ) return false;
  if (!("result" in exactOutcome) || !("controlRef" in exactOutcome)) return false;
  if (
    !nativeContextContinuationAcknowledgementMatches(
      parsedRequest.data,
      exactOutcome.acknowledgement,
    )
  ) return false;
  const current = exactOutcome.controlRef;
  return (
    current.provider === request.run.provider &&
    current.environmentId === request.run.environmentId &&
    current.sessionId === request.run.sessionId &&
    (exactOutcome.result.sessionId === undefined ||
      exactOutcome.result.sessionId === current.sessionId)
  );
}

export interface AgentSessionRef {
  id: string;
  provider?: string;
  controlRef?: AgentRunControlRef;
  contextTransferReceipt?: ContextTransferReceipt;
  metadata?: Record<string, unknown>;
}

export interface AgentEnvironmentEvent {
  type: string;
  data: Record<string, unknown>;
  id?: string;
  normalized?: StreamEvent;
  usage?: TokenUsage;
  /**
   * Delta is one new contribution; cumulative is the total so far for this turn.
   * Cumulative totals include earlier deltas and may repeat during replay.
   * Omission means the provider has not established the aggregation semantics.
   */
  usageMode?: "delta" | "cumulative";
  providerEvent?: unknown;
}

export interface AgentSession extends InteractionStateReader {
  readonly id: string;
  readonly controlRef?: AgentRunControlRef;
  status(options?: { signal?: AbortSignal }): Promise<AgentSessionStatus | null>;
  events(options?: {
    /** Exclusive stable event id previously emitted by this session. */
    since?: string;
    /** Provider execution selected by the durable control reference, when required. */
    executionId?: string;
    signal?: AbortSignal;
  }): AsyncIterable<AgentEnvironmentEvent>;
  result(options?: { signal?: AbortSignal }): Promise<AgentTurnResult>;
  prompt(input: AgentTurnInput): Promise<AgentTurnResult>;
  respondToInteraction?(
    command: InteractionResponseCommand,
    options?: { signal?: AbortSignal },
  ): Promise<InteractionAcknowledgement>;
  contextBoundary?(options?: {
    signal?: AbortSignal;
  }): Promise<NativeContextBoundaryProof | null>;
  continueNative?(
    request: NativeContextContinuationRequest,
    options: AgentNativeContextContinuationOptions,
  ): Promise<AgentNativeContextContinuationResult>;
  /** Inspect the current execution's native boundary without changing its model. */
  modelChangeCapability?(
    run: AgentExactRunControlRef,
    options?: { signal?: AbortSignal },
  ): Promise<AgentRunModelChangeCapability | undefined>;
  changeRunModel?(
    request: AgentRunModelChangeRequest,
    options?: { signal?: AbortSignal },
  ): Promise<AgentRunModelChangeAcknowledgement>;
  steerRun?(
    request: AgentRunSteerRequest,
    options?: { signal?: AbortSignal },
  ): Promise<AgentRunSteerAcknowledgement>;
  cancelRun?(
    request: AgentRunCancellationRequest,
    options?: { signal?: AbortSignal },
  ): Promise<AgentRunCancellationAcknowledgement>;
  cancel(options?: { signal?: AbortSignal }): Promise<void>;
}

/**
 * What one {@link AgentEnvironmentProvider.create} call did for the
 * environment it returned.
 *
 * - `created`: this call provisioned the environment.
 * - `replayed`: an existing environment that matched the idempotency key was
 *   returned. This call provisioned nothing.
 *
 * Absent when the provider cannot distinguish the two. A consumer treats an
 * absent value as unknown and fails closed: it never destroys an environment
 * whose creation it cannot prove, because another caller can hold it.
 */
export type AgentEnvironmentCreation = "created" | "replayed";

/** Fields a consumer can read on the issuer's validated model send receipt. */
export interface AgentModelSendBudgetReceipt {
  readonly authorization: string;
  /** Issuer digest of the request after applying defaults. */
  readonly requestDigest: string;
  readonly maxInFlight: number;
  readonly fenced: boolean;
  readonly fenceReason?: string;
  readonly crossingSend?: number;
  readonly inFlight: number;
  /** A fence alone can still leave sends outstanding. */
  readonly quiescent: boolean;
  /** Physical ledger rows, including any charge above the plan's per-send maximum. */
  readonly sends: readonly {
    readonly send: number;
    readonly state: string;
    readonly chargedTokens?: number;
    readonly reason?: string;
  }[];
  /** Present for token grants. Unknown usage remains a liability after close. */
  readonly tokens?: {
    readonly limit: number;
    readonly maxPerSend: number;
    readonly routeHash: string;
    readonly proven: number;
    readonly unknown: number;
    readonly reserved: number;
  };
}

/** Read or fence this environment's authorization. An interrupted close may have taken effect. */
export interface AgentModelSendBudget {
  get(options?: { signal?: AbortSignal }): Promise<AgentModelSendBudgetReceipt>;
  close(options?: { waitMs?: number; signal?: AbortSignal }): Promise<AgentModelSendBudgetReceipt>;
}

export interface AgentEnvironment {
  readonly id: string;
  readonly provider: string;
  readonly name?: string;
  /** Per-create verdict: a same-key replay returns this environment with creation:"replayed".
   * Absent on get() or when the provider cannot prove the create's outcome. */
  readonly creation?: AgentEnvironmentCreation;
  /** Canonical digest of providerOptions.modelSendBudget, after reading the enforcing ledger. */
  readonly modelSendBudgetDigest?: string;
  /** Optional controls for a verified grant. Absence provides no evidence of unused funds. */
  readonly modelSendBudget?: AgentModelSendBudget;
  /** Authoritative receipt returned only by a qualified context-transfer attachment. */
  readonly contextTransferReceipt?: ContextTransferReceipt;
  /** Trusted metadata only; dispatch requires an installed receipt, never proxy-installed. */
  readonly proxySecretReceipt?: ProxySecretReceipt;
  /** API-verified effective parent pins read from current custody. */
  readonly proxySecretParents?: ProxySecretParents;
  /** Detached provider metadata can include caller annotations; it is not authorization evidence. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** This deployment's capability document; exposed operations match it.
   * Provider capabilities describe what is known before create; deployments
   * reached by one provider can differ in age. Absent when provider capabilities
   * already describe every environment it creates. */
  readonly capabilities?: AgentEnvironmentCapabilities;
  retainFileOutput?: AgentRetainedFileOutputOperation;
  status(options?: { signal?: AbortSignal }): Promise<AgentEnvironmentStatus>;
  stream(input: AgentTurnInput): AsyncIterable<AgentEnvironmentEvent>;
  dispatch?(input: AgentTurnInput): Promise<AgentSessionRef>;
  session?(
    id: string,
    options?: { controlRef?: AgentRunControlRef; signal?: AbortSignal },
  ): AgentSession;
  respondToInteraction?(
    command: InteractionResponseCommand,
    options?: { signal?: AbortSignal },
  ): Promise<InteractionAcknowledgement>;
  read?(path: string, options?: { sessionId?: string; signal?: AbortSignal }): Promise<string>;
  write?(
    path: string,
    content: string,
    options?: { sessionId?: string; signal?: AbortSignal },
  ): Promise<void>;
  exec?(command: string, options?: ExecRequest): Promise<ExecResult>;
  checkpoint?(options?: CheckpointRequest & { signal?: AbortSignal }): Promise<CheckpointRef>;
  fork?(
    checkpoint: CheckpointRef,
    options?: ForkRequest & { signal?: AbortSignal },
  ): Promise<AgentEnvironment>;
  /** Durable, retry-safe checkpoint and environment-fork operations. */
  readonly workspaceBranching?: AgentWorkspaceBranching;
  placement?(options?: { signal?: AbortSignal }): Promise<PlacementInfo>;
  /** Normalized, freshness-tagged observation of this environment. */
  observe?(options?: { signal?: AbortSignal }): Promise<AgentEnvironmentObservation>;
  /** Open or reattach an interactive terminal under a parent execution. */
  attachTerminal?(
    request: TerminalAttachRequest,
    options?: { signal?: AbortSignal },
  ): Promise<TerminalAttachResult>;
  /** Accessor for a live interactive terminal handle. */
  terminal?(
    terminalSessionId: string,
    options?: { signal?: AbortSignal },
  ): AgentTerminalSession;
  /** Start one native coding-agent TUI bound to an exact admitted run. */
  startInteractive?(
    request: AgentInteractiveSessionStart,
    options?: { signal?: AbortSignal },
  ): Promise<AgentInteractiveSessionRef>;
  /** Reconstruct the exact native coding-agent TUI named by a durable reference. */
  interactive?(ref: AgentInteractiveSessionRef): AgentInteractiveSession;
  refresh?(options?: { signal?: AbortSignal }): Promise<void>;
  /**
   * Stop the computer and keep its files and sessions, so that it costs no compute until `wake`.
   * Resolves once it has stopped; `status` then reports `stopped`. End the turn first: a turn that
   * still runs is cut. The provider keeps the files for a limited time only. A provider offers both
   * operations or neither. While the environment sleeps, only `wake` and `destroy` are certain to
   * leave its state clear: another request, a lookup included, can fail or start it again. After an
   * abort or a timeout it may still run: call `sleep` again. It can also reject although the computer
   * has stopped, when the read after the stop is lost: call it again then too.
   *
   * `filesystemId` names the files that are kept. Store it with the environment id, and pass it to
   * `wake`: a caller that restarted cannot tell otherwise whether they are the same. When you have
   * one from an earlier `sleep`, keep that one until `wake` returns another.
   */
  sleep?(options?: { signal?: AbortSignal }): Promise<{ filesystemId: string }>;
  /**
   * Start the computer again with its files, under the same environment id. Resolves once it
   * takes a turn, and at once when it already runs. Rejects with the provider's own refusal, such
   * as no room for it or no money. After the provider's refusal it sleeps on. After an abort or a
   * timeout it may be starting: call `wake` or `sleep` again.
   *
   * `files` is `same` when it has the files that `filesystemId` names. It is `restored` when the
   * provider rebuilt the computer from a backup of this environment: files under the home directory
   * came back as the backup has them, and others, such as installed system packages, may be missing.
   * Tell the agent so before its next turn, and go on with the `filesystemId` returned here.
   *
   * Rejects with an `EnvironmentProviderError` of code `conflict`, which is not retryable, when the
   * files are any others, or the provider does not say which they are. Send it no turn then. The
   * computer may run: `sleep` or `destroy` it.
   *
   * After `wake`, read the environment again with the provider's `get` and use that one for turns. A
   * provider measures what an environment can do when it is read: one that was read while it slept
   * may lack `dispatch`, `session` and others for good, and a rebuilt computer may offer others than
   * before. A provider that offers `wake` therefore offers `get`.
   */
  wake?(options: { filesystemId: string; signal?: AbortSignal }): Promise<{
    files: "same" | "restored";
    filesystemId: string;
  }>;
  /**
   * Release this environment. A first call that resolves with nothing means it is gone. A provider
   * whose environment is not a machine of its own can release it and still not prove that an agent
   * in it stopped; it then resolves with {@link AgentEnvironmentDestroyResult} instead. Read the
   * answer before you record the environment as destroyed. After such an answer, only a later one
   * with no run left proves that the agents stopped; nothing does not.
   */
  destroy?(options?: { signal?: AbortSignal }): Promise<void | AgentEnvironmentDestroyResult>;
}

/** What `AgentEnvironment.destroy` answers when the environment closed and an agent may outlive it. */
export interface AgentEnvironmentDestroyResult {
  /**
   * The runs whose agent the provider could not prove stopped. Each may still be running, change
   * files and use its account. Empty only after an earlier answer: every run it named has stopped.
   */
  readonly agentMayStillBeRunning: readonly AgentExactRunControlRef[];
}

export interface AgentEnvironmentCapabilities {
  profile: AgentProfileCapabilities;
  streaming: {
    live: boolean;
    replay: boolean;
    detach: boolean;
    turnIdempotency: boolean;
  };
  sessions: {
    continue: boolean;
    list: boolean;
    messages: boolean;
    /**
     * The runner lists the commands a session accepts (its slash commands), and the provider can
     * read that list. False says the runner has no list. Absent means the provider does not say;
     * a caller then asks for the list and takes an empty answer as "no list".
     */
    commands?: boolean;
  };
  /**
   * How the runner takes the parts of a turn's input. Absent means the provider does not say, so
   * a caller cannot assume an attached image is seen as an image.
   */
  turnInput?: {
    /**
     * An image part reaches the runner as its own image input. False means the runner is told of
     * the image some other way, such as a path named in the prompt, and may never look at it.
     */
    image: boolean;
  };
  /** Present only when retained-run identity and cancellation are complete. */
  retainedControl?: {
    exactRunIdentity: boolean;
    resultIdentity: boolean;
    eventIdentity: boolean;
    cancellationIdempotency: boolean;
    /** The provider can prohibit all tools for one turn without changing sessions. */
    toolChoiceNone?: true;
    /** The receiver compares and claims the prior execution during admission. */
    previousRun?: true;
  };
  /** Present only when same-session continuation is atomic and retry-safe. */
  nativeContinuation?: {
    atomicBoundary: boolean;
    requestIdempotency: boolean;
    /** The provider exposes the exact continued run before terminal output. */
    admissionControl?: boolean;
  };
  /** Durable portable-context lookup and independently qualified fresh-session admission. */
  contextTransfer?: {
    freshSession: boolean;
    requestIdempotency: boolean;
    lookup: boolean;
    /** get(id, { contextTransfer }) verifies the durable receipt and enables only its first turn. */
    attach?: boolean;
    /** Restores accepted snapshot refs before native admission. Absent or false means unsupported. */
    workspaceSnapshot?: boolean;
  };
  /** Absent when the provider cannot originate or answer interactions. */
  interactions?: InteractionCapabilities;
  /** The provider can enforce an authored schema and attest its terminal value. */
  structuredOutput?: { jsonSchema: true };
  workspace: {
    read: boolean;
    write: boolean;
    exec: boolean;
    git: boolean;
    upload: boolean;
    download: boolean;
    /** The adapter implements exact retained-file publication; absent means unsupported. */
    retainFileOutput?: boolean;
    /** Path bases accepted by the provider's workspace create contract. */
    cwdBases?: {
      repository: boolean;
      host: boolean;
    };
  };
  branching: {
    checkpoint: boolean;
    fork: boolean;
    /** True only when a fork can preserve and prove confidential requirements. */
    confidential?: boolean;
    /** True only when key + canonical request digest semantics are implemented. */
    retrySafe?: boolean;
    /** True only when operations can be recovered by idempotency key. */
    lookup?: boolean;
    /** True only when checkpoints and forked environments have confirmed cleanup. */
    cleanup?: boolean;
  };
  placement: boolean;
  usage: boolean;
  confidential: boolean;
  /** Present only when {@link AgentEnvironmentProvider.exactProcess} is implemented. */
  exactProcess?: {
    egress: readonly AgentExactProcessEgressMode[];
  };
  /**
   * Present only when create honors at least one optional field below.
   * Callers must check each requested field; an absent capability cannot satisfy it.
   *
   * Each member is present only when that field is honored, and the block carries at least one of
   * them. A provider that takes a billing owner but no caller-controlled egress therefore states
   * exactly that, instead of advertising an egress mode it does not accept.
   */
  create?: {
    /** The provider durably binds keyed create input and can reconstruct it after restart. */
    durableIdempotency?: boolean;
    /**
     * Egress modes create accepts, each named once. A mode absent here is refused, never weakened
     * or widened. Absent altogether means create does not read
     * {@link CreateAgentEnvironmentInput.egress} at all.
     */
    egress?: readonly AgentEnvironmentEgressMode[];
    /**
     * True when create carries the billing owner to the platform unchanged. The platform still
     * authorizes the caller for that account; this flag states only that the field is not dropped.
     */
    billingOwner?: boolean;
    /** Create preserves a model-send authorization and verifies it before returning an executable environment. */
    modelSendBudget?: true;
    /** Runtime-owned MCP bindings applied without changing the authored profile. */
    runtimeAttachments?: { mcp: true };
    /**
     * True when create restores {@link WorkspaceRequest.checkpoint} into the new environment,
     * including a checkpoint whose source environment is gone. Absent means create refuses one.
     */
    workspaceCheckpoint?: boolean;
    /**
     * True when create honors {@link WorkspaceRequest.checkpointVerify} after restore (#787).
     * Absent means create refuses a verify list.
     */
    workspaceCheckpointVerify?: boolean;
    /** True only when this qualified receiver verifies and restores WorkspaceRequest.snapshot. */
    workspaceSnapshot?: boolean;
    proxySecrets?: ProxySecretCapabilities;
  };
  /** Per-surface flags for the normalized environment observation. */
  observation?: {
    identity: boolean;
    lifecycle: boolean;
    endpoint: boolean;
    placement: boolean;
    resources: boolean;
    resourceUse: boolean;
    modelUsage: boolean;
    computeBilling: boolean;
    accountUsage: boolean;
  };
  /** Present only when the provider serves an interactive terminal. */
  interactiveTerminal?: {
    attach: boolean;
    input: boolean;
    resize: boolean;
    reattach: boolean;
  };
  /** Present only when the provider can start and rediscover exact agent TUIs. */
  interactiveAgent?: {
    start: boolean;
    /** Provider-issued generation claims fence recovered coordinators. */
    control: boolean;
    status: boolean;
    attach: boolean;
    reattach: boolean;
    sendPrompt: boolean;
    input: boolean;
    resize: boolean;
    stop: boolean;
  };
  /** True when the stream reports a served-model reroute when it happens, as the CLI Bridge does. */
  modelReroutes?: boolean;
}

/** Strict runtime validator for provider capability negotiation. */
export const AgentEnvironmentCapabilitiesSchema = z
  .strictObject({
    profile: AgentProfileCapabilitiesSchema,
    streaming: z.strictObject({
      live: z.boolean(),
      replay: z.boolean(),
      detach: z.boolean(),
      turnIdempotency: z.boolean(),
    }),
    sessions: z.strictObject({
      continue: z.boolean(),
      list: z.boolean(),
      messages: z.boolean(),
      commands: z.boolean().optional(),
    }),
    turnInput: z.strictObject({ image: z.boolean() }).optional(),
    retainedControl: z
      .strictObject({
        exactRunIdentity: z.boolean(),
        resultIdentity: z.boolean(),
        eventIdentity: z.boolean(),
        cancellationIdempotency: z.boolean(),
        toolChoiceNone: z.literal(true).optional(),
        previousRun: z.literal(true).optional(),
      })
      .optional(),
    nativeContinuation: z
      .strictObject({
        atomicBoundary: z.boolean(),
        requestIdempotency: z.boolean(),
        admissionControl: z.boolean().optional(),
      })
      .optional(),
    contextTransfer: z
      .strictObject({
        freshSession: z.boolean(),
        requestIdempotency: z.boolean(),
        lookup: z.boolean(),
        attach: z.boolean().optional(),
        workspaceSnapshot: z.boolean().optional(),
      })
      .optional(),
    interactions: InteractionCapabilitiesSchema.optional(),
    structuredOutput: z.strictObject({ jsonSchema: z.literal(true) }).optional(),
    workspace: z.strictObject({
      read: z.boolean(),
      write: z.boolean(),
      exec: z.boolean(),
      git: z.boolean(),
      upload: z.boolean(),
      download: z.boolean(),
      retainFileOutput: z.boolean().optional(),
      cwdBases: z
        .strictObject({
          repository: z.boolean(),
          host: z.boolean(),
        })
        .optional(),
    }),
    branching: z.strictObject({
      checkpoint: z.boolean(),
      fork: z.boolean(),
      confidential: z.boolean().optional(),
      retrySafe: z.boolean().optional(),
      lookup: z.boolean().optional(),
      cleanup: z.boolean().optional(),
    }),
    placement: z.boolean(),
    usage: z.boolean(),
    confidential: z.boolean(),
    exactProcess: z
      .strictObject({
        egress: z
          .array(z.enum(["blocked", "strict"]))
          .min(1)
          .max(CONTRACT_MAX_ARRAY_LENGTH),
      })
      .optional(),
    create: z
      .strictObject({
        egress: z
          .array(z.enum(["open", "strict", "blocked"]))
          .min(1)
          .max(CONTRACT_MAX_ARRAY_LENGTH)
          .optional(),
        durableIdempotency: z.boolean().optional(),
        billingOwner: z.boolean().optional(),
        modelSendBudget: z.literal(true).optional(),
        runtimeAttachments: z.strictObject({ mcp: z.literal(true) }).optional(),
        proxySecrets: ProxySecretCapabilitiesSchema.optional(),
        workspaceCheckpoint: z.boolean().optional(),
        workspaceCheckpointVerify: z.boolean().optional(),
        workspaceSnapshot: z.boolean().optional(),
      })
      .optional(),
    observation: z
      .strictObject({
        identity: z.boolean(),
        lifecycle: z.boolean(),
        endpoint: z.boolean(),
        placement: z.boolean(),
        resources: z.boolean(),
        resourceUse: z.boolean(),
        modelUsage: z.boolean(),
        computeBilling: z.boolean(),
        accountUsage: z.boolean(),
      })
      .optional(),
    interactiveTerminal: z
      .strictObject({
        attach: z.boolean(),
        input: z.boolean(),
        resize: z.boolean(),
        reattach: z.boolean(),
      })
      .optional(),
    interactiveAgent: z
      .strictObject({
        start: z.boolean(),
        control: z.boolean(),
        status: z.boolean(),
        attach: z.boolean(),
        reattach: z.boolean(),
        sendPrompt: z.boolean(),
        input: z.boolean(),
        resize: z.boolean(),
        stop: z.boolean(),
      })
      .optional(),
    modelReroutes: z.boolean().optional(),
  })
  .superRefine((capabilities, refinement) => {
    if (
      capabilities.retainedControl !== undefined &&
      (!capabilities.retainedControl.exactRunIdentity ||
        !capabilities.retainedControl.resultIdentity ||
        !capabilities.retainedControl.eventIdentity ||
        !capabilities.retainedControl.cancellationIdempotency ||
        !capabilities.streaming.replay ||
        !capabilities.streaming.detach ||
        !capabilities.streaming.turnIdempotency ||
        !capabilities.sessions.continue)
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["retainedControl"],
        message:
          "retained control requires exact run, result, event, cancellation, replay, detach, turn, and session identity together",
      });
    }
    if (
      capabilities.nativeContinuation !== undefined &&
      (!capabilities.nativeContinuation.atomicBoundary ||
        !capabilities.nativeContinuation.requestIdempotency ||
        !capabilities.sessions.continue)
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["nativeContinuation"],
        message:
          "native continuation requires session continuation, atomic boundary admission, and request idempotency together",
      });
    }
    if (
      capabilities.nativeContinuation?.admissionControl === true &&
      capabilities.retainedControl === undefined
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["nativeContinuation", "admissionControl"],
        message: "native continuation requires retained control for early admission",
      });
    }
    const contextTransfer = capabilities.contextTransfer;
    if (
      contextTransfer !== undefined &&
      (!contextTransfer.lookup ||
        (contextTransfer.freshSession && !contextTransfer.requestIdempotency) ||
        ((contextTransfer.attach === true || contextTransfer.workspaceSnapshot === true) &&
          (!contextTransfer.freshSession || !contextTransfer.requestIdempotency)))
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["contextTransfer"],
        message:
          "context transfer requires durable lookup; fresh admission, attachment, and snapshot transfer require fresh-session admission and request idempotency together",
      });
    }
    const durableBranching = [
      capabilities.branching.retrySafe ?? false,
      capabilities.branching.lookup ?? false,
      capabilities.branching.cleanup ?? false,
    ];
    if (
      durableBranching.some(Boolean) &&
      (!durableBranching.every(Boolean) ||
        !capabilities.branching.checkpoint ||
        !capabilities.branching.fork)
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["branching"],
        message:
          "retry-safe branching requires checkpoint, fork, lookup, and cleanup together",
      });
    }
    const egress = capabilities.exactProcess?.egress;
    if (egress && new Set(egress).size !== egress.length) {
      refinement.addIssue({
        code: "custom",
        path: ["exactProcess", "egress"],
        message: "exact process egress modes must be unique",
      });
    }
    const create = capabilities.create;
    if (create !== undefined) {
      if (
        create.durableIdempotency === undefined &&
        create.egress === undefined &&
        create.billingOwner === undefined &&
        create.modelSendBudget === undefined &&
        create.runtimeAttachments === undefined &&
        create.workspaceCheckpoint === undefined &&
        create.workspaceSnapshot === undefined &&
        create.proxySecrets === undefined
      ) {
        refinement.addIssue({
          code: "custom",
          path: ["create"],
          message:
            "a create capability block must state at least one honored field",
        });
      }
      if (create.egress && new Set(create.egress).size !== create.egress.length) {
        refinement.addIssue({
          code: "custom",
          path: ["create", "egress"],
          message: "create egress modes must be unique",
        });
      }
    }
    const terminal = capabilities.interactiveTerminal;
    if (
      terminal !== undefined &&
      (terminal.input || terminal.resize || terminal.reattach) &&
      !terminal.attach
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["interactiveTerminal"],
        message:
          "interactive terminal input, resize, and reattach each require attach",
      });
    }
    const interactiveAgent = capabilities.interactiveAgent;
    if (
      interactiveAgent !== undefined &&
      (interactiveAgent.status ||
        interactiveAgent.attach ||
        interactiveAgent.reattach ||
        interactiveAgent.sendPrompt ||
        interactiveAgent.input ||
        interactiveAgent.resize ||
        interactiveAgent.stop) &&
      !interactiveAgent.start
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["interactiveAgent"],
        message:
          "interactive agent status, attach, reattach, sendPrompt, input, resize, and stop each require start",
      });
    }
    if (
      interactiveAgent !== undefined &&
      (interactiveAgent.attach ||
        interactiveAgent.sendPrompt ||
        interactiveAgent.input ||
        interactiveAgent.resize ||
        interactiveAgent.stop) &&
      !interactiveAgent.control
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["interactiveAgent", "control"],
        message:
          "interactive agent mutation requires provider-issued control claims",
      });
    }
    if (
      interactiveAgent !== undefined &&
      (interactiveAgent.reattach || interactiveAgent.input || interactiveAgent.resize) &&
      !interactiveAgent.attach
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["interactiveAgent"],
        message: "interactive agent reattach, input, and resize each require attach",
      });
    }
    const extensions = capabilities.profile.extensions;
    if (extensions && new Set(extensions).size !== extensions.length) {
      refinement.addIssue({
        code: "custom",
        path: ["profile", "extensions"],
        message: "profile extension namespaces must be unique",
      });
    }
  }) satisfies z.ZodType<AgentEnvironmentCapabilities>;

export interface CreateAgentEnvironmentInput extends AgentEnvironmentLifetime {
  profile: AgentProfileRef;
  /** Runtime-owned attachments participate in keyed identity, not profile identity, and cannot refresh by replay.
   * Refuse unsupported attachments or MCP alias collisions; never log their credentials. */
  runtimeAttachments?: AgentRuntimeAttachments;
  /** Exact caller-owned id required by an accepted destination contract. */
  requestedId?: string;
  /** Agent backend inside the provider, for example "opencode" or "codex". */
  backend?: string;
  workspace?: WorkspaceRequest;
  /** Paths the platform seals with the stopped generation before retirement. */
  retain?: { paths: readonly string[] };
  resources?: ResourceRequest;
  env?: Record<string, string>;
  secrets?: (string | { name: string; host: string; header?: string } | { name: string; exposeInBox: true })[] | "all" | Record<string, string>;
  /** Same declaration as AgentProfile. Empty selections remain explicit wire values.
   * Trusted issuer authorization is required before resolving any reference. */
  proxySecrets?: readonly ProxySecretBinding[];
  /** Host-only total destination-to-parent selection; null means explicit independent root. */
  proxySecretParents?: ProxySecretParents;
  /** Outbound network policy. Omission uses the provider default, which may be a strict allowlist.
   * Declare known required destinations; providers must refuse unsupported modes instead of widening
   * or weakening them. create capabilities name the accepted modes. */
  egress?: AgentEnvironmentEgressPolicy;
  /** Platform account funding managed model usage. Only a trusted service authorized to bill
   * that authenticated user's account may set it; other creates are rejected. */
  billingOwner?: string;
  metadata?: Record<string, unknown>;
  name?: string;
  /** Idempotent create identity: the same key with equal canonical input reconstructs the same
   * environment; different input under that key is refused. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  providerOptions?: Record<string, unknown>;
}

export { agentEnvironmentCreateInputDigest, createAgentEnvironmentWithIdempotency, type AgentEnvironmentCreateIdempotencyRecord } from "./environment-requests.js";

/** Reconstruct an existing environment; never allocates a replacement. */
export interface AgentEnvironmentGetOptions {
  signal?: AbortSignal;
  /** Side-effect-free custody discovery on a qualified provider. Never resumes, installs or
   * rebinds; the returned snapshot cannot execute. Unsupported providers must reject this mode.
   * Expired installed custody may be returned as metadata, never as dispatch authority. */
  readOnly?: true;
  /** Explicit custody attachment through the existing egress lifecycle. Omission reads current
   * custody; [] revokes custom bindings. A get never allocates a replacement environment. */
  proxySecrets?: readonly ProxySecretBinding[];
  /** Host-only total destination-to-parent selection; null means explicit independent root. */
  proxySecretParents?: ProxySecretParents;
  expectedProxySecretGeneration?: number;
  requireInPlace?: boolean;
  /**
   * The transport's own request retries for this lookup. `{ attempts: 1 }` sends one request and
   * returns its answer (a 503 with its Retry-After included), so a caller that paces its own
   * retries sees every answer. Omitted keeps the provider's default.
   */
  retry?: { readonly attempts: number };
  /**
   * Authorize the first turn of an accepted portable transfer. The provider looks up the exact
   * durable operation and returns its dispatch-capable environment with contextTransferReceipt.
   * A missing, uncertain, conflicting or unsupported receipt refuses attachment. The request's
   * exact profile, workspace and resources remain authoritative; use readOnly for discovery without reconnect side effects.
   */
  contextTransfer?: ContextTransferRequest;
}

// Keep the existing parser strict: published providers that import it must not silently
// accept readOnly and then perform their ordinary reconnect side effects.
const environmentGetSignalSchema = z.custom<AbortSignal>().optional();
export const AgentEnvironmentGetOptionsSchema = z.strictObject({
  signal: environmentGetSignalSchema,
  proxySecrets: ProxySecretsSchema.optional(),
  proxySecretParents: ProxySecretParentsSchema.optional(),
  ...ProxySecretUpdateControlsSchema.shape,
  contextTransfer: ContextTransferRequestSchema.optional(),
  retry: z.strictObject({ attempts: z.number().int().min(1) }).optional(),
}).superRefine((options, ctx) => {
  if (options.proxySecretParents !== undefined &&
      (options.proxySecrets === undefined || !isProxySecretParentsTotal(options.proxySecrets, options.proxySecretParents))) {
    ctx.addIssue({ code: "custom", path: ["proxySecretParents"], message: "parent map requires an explicit total proxySecrets selection" });
  }
  if (options.proxySecrets !== undefined && options.contextTransfer !== undefined) {
    ctx.addIssue({ code: "custom", path: ["proxySecrets"], message: "context-transfer attachment cannot also change proxy custody" });
  }
  if (options.proxySecrets === undefined &&
      (options.expectedProxySecretGeneration !== undefined || options.requireInPlace !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["proxySecrets"], message: "proxy update controls require an explicit proxySecrets selection" });
  }
}) satisfies z.ZodType<AgentEnvironmentGetOptions>;

/** Explicit opt-in for providers implementing side-effect-free, non-executable discovery. */
export const AgentEnvironmentReadOnlyGetOptionsSchema = z.strictObject({
  signal: environmentGetSignalSchema,
  readOnly: z.literal(true),
}) satisfies z.ZodType<AgentEnvironmentGetOptions>;

export interface AgentEnvironmentProvider {
  readonly name: string;
  readonly exactProcess?: AgentExactProcessProvider;
  /** Host-only store; expectedUpdatedAt rejects stale writes and removal without mutation. */
  readonly secrets?: {
    create(name: string, value: string, options?: { proxySecrets?: readonly ProxySecretBinding[]; exposeInBox?: true; reason?: string }): Promise<unknown>;
    list?(): Promise<readonly { name: string; updatedAt: Date; proxySecrets?: readonly ProxySecretBinding[]; exposeInBox?: true; reason?: string }[]>;
    update?(name: string, value: string, options?: { expectedUpdatedAt?: string; proxySecrets?: readonly ProxySecretBinding[]; exposeInBox?: true; reason?: string }): Promise<unknown>;
    delete(name: string, options?: { expectedUpdatedAt?: string }): Promise<unknown>;
  };
  /** Durable fresh-session portable context admission, when supported. */
  readonly contextTransfer?: AgentContextTransferProvider;
  /** Source-scoped branch recovery; operation IDs identify lookup and cleanup, never source authority. */
  readonly workspaceBranching?: AgentWorkspaceBranchingProvider;
  capabilities():
    | AgentEnvironmentCapabilities
    | Promise<AgentEnvironmentCapabilities>;
  validateProfile?(
    profile: AgentProfileRef,
  ): AgentProfileValidationResult | Promise<AgentProfileValidationResult>;
  /**
   * Create or reconstruct one environment that is ready to accept a turn.
   *
   * A returned environment answers {@link AgentEnvironment.stream} and every
   * other operation its capability document claims. A provider whose platform
   * starts an environment asynchronously holds this call until the environment
   * is running, and fails the call with the platform's reason when it never
   * gets there; it never returns a half-started environment for the caller to
   * poll. Every runtime seam relies on this: a caller streams the first turn
   * immediately after create, with nothing in between.
   *
   * With `input.idempotencyKey`, the provider must return the same environment
   * for the same canonical input and reject any changed input before creating.
   * A provider without durable keyed admission must reject a keyed request before provisioning.
   * Without a key, each call may create a fresh environment.
   */
  create(input: CreateAgentEnvironmentInput): Promise<AgentEnvironment>;
  get?(id: string, options?: AgentEnvironmentGetOptions): Promise<AgentEnvironment | null>;
  list?(query?: AgentEnvironmentQuery, options?: { signal?: AbortSignal }): Promise<AgentEnvironmentSummary[]>;
}

/** Provider-owned portable context admission with retry-safe lookup. */
export interface AgentContextTransferProvider {
  transfer(
    request: ContextTransferRequest,
    options?: {
      signal?: AbortSignal;
      /** Authorized source artifacts for this attempt; never part of the accepted wire request. */
      artifacts?: AgentCandidateArtifactPort;
    },
  ): Promise<ContextTransferResult>;
  lookup(
    request: ContextTransferRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ContextTransferResult | undefined>;
}
