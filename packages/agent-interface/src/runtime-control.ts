import { NativeSessionObservedEventSchema } from "./native-session-event.js";
import { z } from "zod";
import type { StreamEvent } from "./stream-events.js";
import {
  canonicalCandidateDigest,
  sha256DigestSchema,
} from "./agent-candidate-schema-common.js";
import type { Sha256Digest } from "./agent-candidate.js";
import {
  CONTRACT_MAX_ARRAY_LENGTH,
  boundedEventContentJsonSchema,
  boundedEventContentRecordSchema,
  boundedEventContentStringSchema,
  boundedIdentifierSchema,
  boundedJsonRecordSchema,
  boundedStringSchema,
  isBoundedEventContentJson,
} from "./contract-limits.js";
import { ModelUsageSchema } from "./environment-observation.js";
import { InteractionRequestSchema } from "./interaction.js";
import { DurablePlanSchema } from "./plan.js";

const stableIdSchema = boundedIdentifierSchema;

/** Provider-neutral coordinates sufficient to recreate control of one run. */
export interface AgentRunControlRef {
  runId: string;
  provider: string;
  environmentId: string;
  sessionId?: string;
  executionId?: string;
  /** Provider admission digest for detecting changed-input run reuse. */
  requestDigest?: Sha256Digest;
}

export const AgentRunControlRefSchema = z.strictObject({
  runId: stableIdSchema,
  provider: stableIdSchema,
  environmentId: stableIdSchema,
  sessionId: stableIdSchema.optional(),
  executionId: stableIdSchema.optional(),
  requestDigest: sha256DigestSchema.optional(),
}) satisfies z.ZodType<AgentRunControlRef>;

/** Coordinates that are complete enough for a retryable state-changing action. */
export interface AgentExactRunControlRef extends AgentRunControlRef {
  sessionId: string;
  executionId: string;
  requestDigest: Sha256Digest;
}

export const AgentExactRunControlRefSchema = AgentRunControlRefSchema.extend({
  sessionId: stableIdSchema,
  executionId: stableIdSchema,
  requestDigest: sha256DigestSchema,
}) satisfies z.ZodType<AgentExactRunControlRef>;

/**
 * Whether two references name the same run.
 *
 * Comparison is over the reference's canonical form rather than a list of
 * field names, so a reference that gains a field is compared on it without a
 * caller having to remember: two runs that differ only in a field nobody
 * enumerated must not read as one run.
 */
export function sameAgentRunControlRef(
  left: AgentRunControlRef,
  right: AgentRunControlRef,
): boolean {
  return canonicalCandidateDigest(left) === canonicalCandidateDigest(right);
}

export type AgentRunCancellationEffect =
  | "cancel_requested"
  | "cancelled"
  | "not_live"
  | "unknown";

/** Steering targets the running execution. The operation id makes a transport retry safe. */
export const AgentRunSteerRequestSchema = z.strictObject({
  operationId: stableIdSchema,
  run: AgentExactRunControlRefSchema,
  message: boundedEventContentStringSchema.refine((message) => message.trim().length > 0),
  interrupt: z.boolean(),
});
export type AgentRunSteerRequest = z.infer<typeof AgentRunSteerRequestSchema>;

/** Queued means the native session accepted the input. Its subsequent output establishes use. */
export const AgentRunSteerAcknowledgementSchema = z.strictObject({
  operationId: stableIdSchema,
  run: AgentExactRunControlRefSchema,
  requestDigest: sha256DigestSchema,
  status: z.enum(["queued", "replayed", "not_live", "unsupported", "conflict", "unknown"]),
});
export type AgentRunSteerAcknowledgement = z.infer<typeof AgentRunSteerAcknowledgementSchema>;

export const AgentRunModelChangeBoundarySchema = z.enum([
  "next_model_request", "next_turn", "unsupported",
]);
export type AgentRunModelChangeBoundary = z.infer<typeof AgentRunModelChangeBoundarySchema>;

const modelChange = z.strictObject({
  model: stableIdSchema,
  boundary: AgentRunModelChangeBoundarySchema,
});

/** Select a model on the same provider seat for the explicitly requested boundary. */
export const AgentRunModelChangeRequestSchema = AgentRunSteerRequestSchema
  .omit({ message: true, interrupt: true })
  .extend({ modelChange: modelChange.extend({ boundary: z.enum(["next_model_request", "next_turn"]) }) });
export type AgentRunModelChangeRequest = z.infer<typeof AgentRunModelChangeRequestSchema>;

/** Acknowledges native admission. Subsequent provider output establishes the effective model. */
export const AgentRunModelChangeAcknowledgementSchema = AgentRunSteerAcknowledgementSchema
  .extend({ modelChange })
  .refine((ack) => (ack.status !== "queued" && ack.status !== "replayed") ||
    ack.modelChange.boundary !== "unsupported", {
    path: ["modelChange", "boundary"],
    message: "an admitted change must apply at the requested model boundary",
  });
export type AgentRunModelChangeAcknowledgement = z.infer<typeof AgentRunModelChangeAcknowledgementSchema>;

/** The existing exact steering transport accepts one operation per request. */
export const AgentRunSteerControlRequestSchema = z.union([AgentRunSteerRequestSchema, AgentRunModelChangeRequestSchema]);
export const AgentRunSteerControlAcknowledgementSchema = z.union([
  AgentRunSteerAcknowledgementSchema, AgentRunModelChangeAcknowledgementSchema,
]);
export type AgentRunSteerControlRequest = z.infer<typeof AgentRunSteerControlRequestSchema>;
export type AgentRunSteerControlAcknowledgement = z.infer<typeof AgentRunSteerControlAcknowledgementSchema>;

function exactSteerReceiptMatches(
  request: AgentRunSteerControlRequest,
  acknowledgement: AgentRunSteerControlAcknowledgement,
): boolean {
  return acknowledgement.operationId === request.operationId &&
    sameAgentRunControlRef(acknowledgement.run, request.run) &&
    acknowledgement.requestDigest === canonicalCandidateDigest(request);
}

export function agentRunSteerAcknowledgementMatchesRequest(
  request: AgentRunSteerRequest,
  acknowledgement: AgentRunSteerAcknowledgement,
): boolean {
  return exactSteerReceiptMatches(request, acknowledgement);
}

export function agentRunModelChangeAcknowledgementMatchesRequest(
  request: AgentRunModelChangeRequest,
  acknowledgement: AgentRunModelChangeAcknowledgement,
): boolean {
  const ack = AgentRunModelChangeAcknowledgementSchema.safeParse(acknowledgement);
  return ack.success && ack.data.modelChange.model === request.modelChange.model &&
    ((ack.data.status !== "queued" && ack.data.status !== "replayed") ||
      ack.data.modelChange.boundary === request.modelChange.boundary) &&
    exactSteerReceiptMatches(request, ack.data);
}

/** The retained host records an explicit next-turn selection until an independently admitted turn consumes it. */
export const AgentRunModelChangeCapabilitySchema = z.strictObject({
  run: AgentExactRunControlRefSchema,
  boundary: AgentRunModelChangeBoundarySchema,
  selection: z.strictObject({
    request: AgentRunModelChangeRequestSchema,
    acknowledgement: AgentRunModelChangeAcknowledgementSchema,
  }).optional(),
}).refine(({ run, selection }) => {
  if (!selection) return true;
  const { request, acknowledgement } = selection;
  return request.modelChange.boundary === "next_turn" &&
    (acknowledgement.status === "queued" || acknowledgement.status === "replayed") &&
    sameAgentRunControlRef(run, request.run) &&
    agentRunModelChangeAcknowledgementMatchesRequest(request, acknowledgement);
}, { path: ["selection"], message: "expected an accepted next-turn selection for the exact observed execution" });
export type AgentRunModelChangeCapability = z.infer<typeof AgentRunModelChangeCapabilitySchema>;

export interface AgentRunCancellationRequestMaterial {
  operationId: string;
  run: AgentExactRunControlRef;
  reason?: string;
}

export interface AgentRunCancellationRequest
  extends AgentRunCancellationRequestMaterial {
  requestDigest: Sha256Digest;
}

export function agentRunCancellationRequestDigest(
  request: AgentRunCancellationRequestMaterial,
): Sha256Digest {
  const parsed = AgentRunCancellationRequestMaterialSchema.parse(request);
  return canonicalCandidateDigest({
    operationId: parsed.operationId,
    run: parsed.run,
    ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
  });
}

const AgentRunCancellationRequestMaterialSchema = z.strictObject({
  operationId: stableIdSchema,
  run: AgentExactRunControlRefSchema,
  reason: boundedStringSchema.min(1).max(2_048).optional(),
});

export const AgentRunCancellationRequestSchema = z
  .strictObject({
    ...AgentRunCancellationRequestMaterialSchema.shape,
    requestDigest: sha256DigestSchema,
  })
  .superRefine((request, refinement) => {
    const { requestDigest: _requestDigest, ...material } = request;
    if (request.requestDigest !== agentRunCancellationRequestDigest(material)) {
      refinement.addIssue({
        code: "custom",
        path: ["requestDigest"],
        message: "run cancellation request digest does not match its content",
      });
    }
  }) satisfies z.ZodType<AgentRunCancellationRequest>;

export interface AgentRunCancellationAcknowledgement {
  operationId: string;
  requestDigest: Sha256Digest;
  run: AgentExactRunControlRef;
  status: "accepted" | "replayed" | "conflict" | "unknown";
  effect: AgentRunCancellationEffect;
  message?: string;
  retryable?: boolean;
  existingRequestDigest?: Sha256Digest;
}

export const AgentRunCancellationAcknowledgementSchema = z
  .strictObject({
    operationId: stableIdSchema,
    requestDigest: sha256DigestSchema,
    run: AgentExactRunControlRefSchema,
    status: z.enum(["accepted", "replayed", "conflict", "unknown"]),
    effect: z.enum(["cancel_requested", "cancelled", "not_live", "unknown"]),
    message: boundedStringSchema.min(1).optional(),
    retryable: z.boolean().optional(),
    existingRequestDigest: sha256DigestSchema.optional(),
  })
  .superRefine((acknowledgement, refinement) => {
    const known = acknowledgement.effect !== "unknown";
    if (
      ((acknowledgement.status === "accepted" ||
        acknowledgement.status === "replayed") &&
        !known) ||
      ((acknowledgement.status === "conflict" ||
        acknowledgement.status === "unknown") &&
        known)
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["effect"],
        message: "cancellation status and effect certainty do not agree",
      });
    }
    if (
      acknowledgement.status === "conflict" &&
      acknowledgement.existingRequestDigest === undefined
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["existingRequestDigest"],
        message: "a cancellation conflict must include the existing digest",
      });
    }
    if (
      acknowledgement.status === "conflict" &&
      acknowledgement.existingRequestDigest === acknowledgement.requestDigest
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["existingRequestDigest"],
        message: "a cancellation conflict must identify a different request",
      });
    }
    if (
      acknowledgement.status !== "conflict" &&
      acknowledgement.existingRequestDigest !== undefined
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["existingRequestDigest"],
        message: "only a cancellation conflict may include an existing digest",
      });
    }
    if (
      acknowledgement.status === "unknown" &&
      (acknowledgement.message === undefined || acknowledgement.retryable !== false)
    ) {
      refinement.addIssue({
        code: "custom",
        path: ["retryable"],
        message: "an unknown cancellation outcome must be explicit and non-repeatable",
      });
    }
  }) satisfies z.ZodType<AgentRunCancellationAcknowledgement>;

export function agentRunCancellationAcknowledgementMatchesRequest(
  request: AgentRunCancellationRequest,
  acknowledgement: AgentRunCancellationAcknowledgement,
): boolean {
  const exactRequest = AgentRunCancellationRequestSchema.safeParse(request);
  const exactAcknowledgement =
    AgentRunCancellationAcknowledgementSchema.safeParse(acknowledgement);
  if (!exactRequest.success || !exactAcknowledgement.success) return false;
  return (
    exactAcknowledgement.data.operationId === exactRequest.data.operationId &&
    exactAcknowledgement.data.requestDigest === exactRequest.data.requestDigest &&
    sameAgentRunControlRef(exactAcknowledgement.data.run, exactRequest.data.run)
  );
}

const unknownRecordSchema = boundedJsonRecordSchema;
const partBase = {
  id: stableIdSchema,
  sessionID: stableIdSchema,
  messageID: stableIdSchema,
};
const toolTimeSchema = z.strictObject({
  start: z.number().finite(),
  end: z.number().finite().optional(),
});
const toolStateSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("pending"),
    input: boundedEventContentRecordSchema,
    raw: boundedEventContentStringSchema.optional(),
  }),
  z.strictObject({
    status: z.literal("running"),
    input: boundedEventContentRecordSchema,
    title: boundedStringSchema.optional(),
    metadata: unknownRecordSchema.optional(),
    time: z.strictObject({ start: z.number().finite() }).optional(),
  }),
  z.strictObject({
    status: z.literal("completed"),
    input: boundedEventContentRecordSchema,
    output: boundedEventContentJsonSchema,
    title: boundedStringSchema.optional(),
    metadata: unknownRecordSchema.optional(),
    time: z.strictObject({
      start: z.number().finite(),
      end: z.number().finite(),
    }).optional(),
  }),
  z.strictObject({
    status: z.enum(["error", "failed"]),
    input: boundedEventContentRecordSchema,
    error: boundedStringSchema.optional(),
    output: boundedEventContentJsonSchema.optional(),
    metadata: unknownRecordSchema.optional(),
    time: toolTimeSchema.optional(),
  }),
]);
const partSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...partBase, type: z.literal("text"), text: boundedEventContentStringSchema }),
  z.strictObject({
    ...partBase,
    type: z.literal("tool"),
    callID: stableIdSchema.optional(),
    tool: stableIdSchema,
    state: toolStateSchema,
    metadata: unknownRecordSchema.optional(),
  }),
  z.strictObject({
    ...partBase,
    type: z.literal("reasoning"),
    text: boundedEventContentStringSchema,
  }),
  z.strictObject({
    ...partBase,
    type: z.literal("file"),
    filename: boundedStringSchema.optional(),
    mediaType: boundedStringSchema.optional(),
    url: boundedStringSchema.optional(),
  }),
  z.strictObject({
    ...partBase,
    type: z.literal("subtask"),
    // Content, not metadata: see environment-runtime.ts.
    prompt: boundedEventContentStringSchema,
    description: boundedStringSchema,
    agent: stableIdSchema,
  }),
]);

const TERMINAL_CHILD_TASK_STATUSES = new Set(["completed", "failed", "cancelled"]);
const epochMillisecondsSchema = z.number().finite().nonnegative();

/** What holds for every child a provider reports. `paths` says where the event keeps each fact. */
function checkChild(
  child: {
    id: string;
    parentId: string | undefined;
    time: { started?: number; updated?: number; ended?: number } | undefined;
  },
  paths: { parent: string[]; time: string[] },
  refinement: z.RefinementCtx,
): void {
  const { started, updated, ended } = child.time ?? {};
  for (const [field, name, at] of [["updated", "update", updated], ["ended", "end", ended]] as const) {
    if (started !== undefined && at !== undefined && at < started) {
      refinement.addIssue({
        code: "custom",
        path: [...paths.time, field],
        message: `a child task ${name} time cannot precede its start time`,
      });
    }
  }
  if (child.parentId === child.id) {
    refinement.addIssue({
      code: "custom",
      path: paths.parent,
      message: "a child task cannot be its own parent",
    });
  }
}

/**
 * Provider-native child task lifecycle. Identity comes only from `childId`,
 * `parentChildId`, and `sourceEventId`; `raw` is opaque and bounded. A provider
 * without a stable `childId` emits no `child-task` event.
 */
const ChildTaskEventSchema = z
  .strictObject({
    type: z.literal("child-task"),
    childId: stableIdSchema,
    parentChildId: stableIdSchema.optional(),
    status: z.enum(["started", "running", "completed", "failed", "cancelled"]),
    title: boundedStringSchema.optional(),
    time: z.strictObject({
      started: epochMillisecondsSchema,
      updated: epochMillisecondsSchema,
      ended: epochMillisecondsSchema.optional(),
    }),
    runner: stableIdSchema.optional(),
    model: stableIdSchema.optional(),
    usage: ModelUsageSchema.optional(),
    terminalReason: boundedStringSchema.optional(),
    sourceEventId: stableIdSchema,
    raw: boundedJsonRecordSchema.optional(),
  })
  .superRefine((event, refinement) => {
    const terminal = TERMINAL_CHILD_TASK_STATUSES.has(event.status);
    if (!terminal && event.time.ended !== undefined) {
      refinement.addIssue({
        code: "custom",
        path: ["time", "ended"],
        message: "only a terminal child task status may carry an end time",
      });
    }
    if (!terminal && event.terminalReason !== undefined) {
      refinement.addIssue({
        code: "custom",
        path: ["terminalReason"],
        message: "only a terminal child task status may carry a terminal reason",
      });
    }
    checkChild(
      { id: event.childId, parentId: event.parentChildId, time: event.time },
      { parent: ["parentChildId"], time: ["time"] },
      refinement,
    );
  });

const tokenCountSchema = ModelUsageSchema.shape.inputTokens;

/** Runtime validator for every member of the existing canonical event union. */
const CanonicalStreamEventUnionSchema = z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("message.part.updated"),
      part: partSchema,
      delta: boundedEventContentStringSchema.optional(),
    }),
    z.strictObject({
      type: z.literal("tool-heartbeat"),
      toolName: stableIdSchema,
      partId: stableIdSchema,
      elapsedMs: z.number().finite().nonnegative(),
    }),
    z.strictObject({
      type: z.literal("tool-slow"),
      toolName: stableIdSchema,
      partId: stableIdSchema,
      elapsedMs: z.number().finite().nonnegative(),
      thresholdMs: z.number().finite().nonnegative(),
    }),
    z.strictObject({
      type: z.literal("model-processing"),
      phase: z.enum(["tool-result", "generating", "thinking"]),
      toolName: stableIdSchema.optional(),
      elapsedMs: z.number().finite().nonnegative().optional(),
    }),
    z.strictObject({
      type: z.literal("status"),
      status: z.enum([
        "started",
        "processing",
        "completed",
        "failed",
        "cancelled",
      ]),
      detail: boundedStringSchema.optional(),
    }),
    z.strictObject({
      type: z.literal("warning"),
      code: stableIdSchema,
      message: boundedStringSchema,
    }),
    z.strictObject({
      type: z.literal("raw"),
      backend: stableIdSchema,
      event: boundedEventContentJsonSchema,
    }),
    NativeSessionObservedEventSchema,
    z.strictObject({
      type: z.literal("session.updated"),
      sessionId: stableIdSchema,
      title: boundedStringSchema.optional(),
      time: z.strictObject({
        created: z.number().finite().optional(),
        updated: z.number().finite().optional(),
      }).optional(),
    }),
    z.strictObject({
      type: z.literal("interaction"),
      request: InteractionRequestSchema,
    }),
    z.strictObject({
      type: z.literal("interaction.cancel"),
      id: stableIdSchema,
      reason: boundedStringSchema.optional(),
    }),
    z.strictObject({
      type: z.literal("plan.submitted"),
      plan: DurablePlanSchema,
    }),
  ChildTaskEventSchema,
    z.strictObject({
      type: z.literal("usage"),
      inputTokens: tokenCountSchema.optional(),
      cachedInputTokens: tokenCountSchema.optional(),
      cacheWriteTokens: tokenCountSchema.optional(),
      outputTokens: tokenCountSchema.optional(),
      reasoningTokens: tokenCountSchema.optional(),
      costUsd: z.number().finite().nonnegative().optional(),
      scope: z.enum(["call", "turn", "session"]),
      estimated: z.literal(false),
    }),
    z.strictObject({
      type: z.literal("todo"),
      items: z.array(z.strictObject({
        id: stableIdSchema,
        text: boundedStringSchema,
        status: z.enum(["pending", "in_progress", "completed"]),
      })).max(CONTRACT_MAX_ARRAY_LENGTH),
    }),
    z.strictObject({
      type: z.literal("compaction"),
      phase: z.enum(["started", "completed"]),
      summary: boundedEventContentStringSchema.optional(),
    }),
    z.strictObject({
      type: z.literal("background"),
      id: stableIdSchema,
      kind: boundedStringSchema,
      status: boundedStringSchema,
      toolCallId: stableIdSchema.optional(),
      child: z.strictObject({
        kind: z.enum(["subagent", "workflow", "shell"]),
        parent: z.strictObject({
          kind: z.enum(["session", "child"]),
          id: stableIdSchema,
        }).optional(),
        name: boundedStringSchema.optional(),
        model: boundedStringSchema.optional(),
        inSession: stableIdSchema.optional(),
        turnId: stableIdSchema.optional(),
        unobserved: z.literal(true).optional(),
        sourceEventId: stableIdSchema.optional(),
        time: z.strictObject({
          started: epochMillisecondsSchema.optional(),
          updated: epochMillisecondsSchema.optional(),
          ended: epochMillisecondsSchema.optional(),
        }).optional(),
      }).optional(),
    }).superRefine(({ id, child }, refinement) => checkChild(
      { id, parentId: child?.parent?.kind === "child" ? child.parent.id : undefined, time: child?.time },
      { parent: ["child", "parent", "id"], time: ["child", "time"] },
      refinement,
    )),
]);

export const CanonicalStreamEventSchema: z.ZodType<StreamEvent> =
  CanonicalStreamEventUnionSchema.superRefine((event, refinement) => {
    // Zod retains explicitly supplied optional `undefined` fields, whereas a
    // JSON event omits them. Canonical events use that wire-equivalent omission
    // without making raw provider records accept undefined.
    if (!isBoundedEventContentJson(event, { omitUndefinedObjectFields: true })) {
      refinement.addIssue({
        code: "custom",
        message: "canonical stream event exceeds its serialized byte bound",
      });
    }
  });

/** Ordered, replayable envelope around the existing canonical event union. */
export interface RuntimeEventEnvelope {
  runId: string;
  eventId: string;
  sequence: number;
  cursor?: string;
  occurredAt?: string;
  receivedAt: string;
  event: StreamEvent;
}

export const RuntimeEventEnvelopeSchema = z.strictObject({
  runId: stableIdSchema,
  eventId: stableIdSchema,
  sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  cursor: stableIdSchema.optional(),
  occurredAt: z.iso.datetime().max(64).optional(),
  receivedAt: z.iso.datetime().max(64),
  event: CanonicalStreamEventSchema,
}) satisfies z.ZodType<RuntimeEventEnvelope>;
