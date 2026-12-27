import type { SandboxEvent } from "@tangle-network/sandbox";
import {
  AgentRunModelChangeRequestSchema,
  AgentRunModelChangeAcknowledgementSchema,
  agentRunModelChangeAcknowledgementMatchesRequest,
  sameAgentRunControlRef,
  agentStructuredOutputReceiptSchema,
  CanonicalStreamEventSchema,
  boundedEventContentRecordSchema,
  type AgentExactRunControlRef,
  type StreamEvent,
  type StreamStatus,
} from "@tangle-network/agent-interface";
import type { AgentEnvironmentEvent } from "@tangle-network/agent-interface/environment-provider";
import { optionalNonEmptyString } from "./tangle-environment-values.js";
import { tokenUsageFromData } from "./tangle-result-values.js";
import { projectAgentTerminalRecord } from "@tangle-network/sandbox/runtime";

type EventRecord = Record<string, unknown>;

/** The sidecar sends this envelope when an SSE connection is ready. */
export function isSandboxConnectionMarker(event: SandboxEvent): boolean {
  if (!event || typeof event !== "object") return false;
  const record = event as unknown as EventRecord;
  if (record.type === "connection.established") return true;
  const data = record.data;
  return (
    data !== null &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    (data as EventRecord).type === "connection.established"
  );
}

/**
 * A check for each event of one exact replay (`executionId` and `lastEventId`
 * both set) that throws on the Sandbox SDK's report that the runtime refused it.
 *
 * The runtime refuses a replay with 403 when the run belongs to another session
 * and with 404 when no session names it. The SDK's streamPrompt never throws:
 * it yields the refusal as an error event carrying that HTTP status, before any
 * frame of the run, then a failed `done` that names no run. Read as events, that
 * is a failed run that is not this one (agent-sdk UP-09), so the replay throws.
 * A 403 or 404 after the run's first frame is the run's own event.
 */
export function exactReplayRefusalCheck(): (event: SandboxEvent) => void {
  let answered = false;
  return (event) => {
    if (answered || isSandboxConnectionMarker(event)) return;
    answered = true;
    const record = event as unknown as EventRecord;
    const data = record.data as EventRecord | undefined;
    if (record.type !== "error" || record.id !== undefined) return;
    if (data?.status === 403) {
      throw new Error("Tangle refused the exact replay: the run belongs to another session");
    }
    if (data?.status === 404) {
      throw new Error("Tangle refused the exact replay: no session names the run");
    }
  };
}

/**
 * The session ids a Sandbox event carries, kept separate by field position.
 *
 * `runFrameSessionId` is `data.sessionId`/`data.sessionID`. The run/stream lane
 * copies the public resume key from the adapter on `session.updated`.
 * That key can differ from the Runtime session and is not native identity evidence.
 *
 * `envelopeSessionId` is the `properties` and `properties.info` position of an
 * /agents/events frame, plus `properties.part` on a frame type that publishes a
 * part. The sidecar rewrites the backend's own ids to the runtime ids before it
 * publishes there, so that position names the runtime session on every frame
 * type it shapes.
 *
 * `sessionId` is the frame's own session id for a consumer that does not care
 * which position carried it: the run-frame position when present, otherwise the
 * envelope position. It repeats one of those two values and is never a third
 * one, so a caller that must know the position reads the position.
 */
export type SandboxEventIdentity = {
  executionId?: string;
  sessionId?: string;
  runFrameSessionId?: string;
  envelopeSessionId?: string;
};

/**
 * The frame types whose `properties.part` the sidecar shapes.
 *
 * A `raw` frame carries a backend event the sidecar does not shape, so any
 * `sessionID` inside it is the backend's own value and names no runtime
 * session. The part position is therefore read only on a frame type that
 * publishes a rewritten part. A type outside this set keeps its data opaque.
 */
const PART_BEARING_FRAME_TYPES: ReadonlySet<string> = new Set([
  "message.part.updated",
]);

/**
 * The session ids a frame carries, one per field position.
 *
 * Every position that names a session is an assertion the frame makes about
 * itself, so each one is compared. Reducing them to a single precedence winner
 * leaves the losing position unchecked.
 */
export function carriedSessionIds(
  identity: SandboxEventIdentity,
): readonly string[] {
  return [identity.runFrameSessionId, identity.envelopeSessionId].filter(
    (value): value is string => value !== undefined,
  );
}

/** Unwrap the nested identity carriers of a session-bus frame. */
function sessionEnvelope(
  data: EventRecord,
  type: string | undefined,
): {
  properties?: EventRecord;
  info?: EventRecord;
  part?: EventRecord;
} {
  const record = (value: unknown): EventRecord | undefined =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as EventRecord)
      : undefined;
  const properties = record(data.properties);
  // `data.part` is the run lane's raw backend part, whose ids are the backend's
  // own. Only the part under `properties` has been rewritten to the runtime ids.
  return {
    properties,
    info: record(properties?.info),
    part:
      type !== undefined && PART_BEARING_FRAME_TYPES.has(type)
        ? record(properties?.part)
        : undefined,
  };
}

/**
 * The one value a set of alias fields carries.
 *
 * The aliases of an id within one frame are copies of a single value, so two
 * different values across them is a frame claiming two identities. Such a frame
 * is refused rather than resolved by field precedence, which would leave the
 * losing alias unchecked.
 */
function agreedIdentifier(
  values: readonly unknown[],
  label: string,
): string | undefined {
  let agreed: string | undefined;
  for (const raw of values) {
    if (raw === undefined || raw === null) continue;
    const value = optionalNonEmptyString(raw, label);
    if (value === undefined) continue;
    if (agreed === undefined) {
      agreed = value;
      continue;
    }
    if (agreed !== value) {
      throw new Error(`${label} disagreed across the fields that carry it`);
    }
  }
  return agreed;
}

/** Read identity from both run frames and /agents/events session envelopes. */
export function sandboxEventIdentity(event: SandboxEvent): SandboxEventIdentity {
  const record = event as unknown as EventRecord;
  const data = record.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {};
  }
  const dataRecord = data as EventRecord;
  const { properties, info, part } = sessionEnvelope(
    dataRecord,
    typeof record.type === "string" ? record.type : undefined,
  );
  const runFrameSessionId = agreedIdentifier(
    [dataRecord.sessionId, dataRecord.sessionID],
    "Tangle Sandbox event sessionId",
  );
  const envelopeSessionId = agreedIdentifier(
    [
      properties?.sessionId,
      properties?.sessionID,
      info?.sessionId,
      info?.sessionID,
      part?.sessionId,
      part?.sessionID,
    ],
    "Tangle Sandbox event sessionId",
  );
  return {
    executionId: agreedIdentifier(
      [dataRecord.executionId, properties?.executionId, info?.executionId],
      "Tangle Sandbox event executionId",
    ),
    sessionId: runFrameSessionId ?? envelopeSessionId,
    runFrameSessionId,
    envelopeSessionId,
  };
}

/** Read the `title`/`time` content of a `session.updated` frame in either shape. */
function sessionUpdateContent(data: EventRecord): {
  title?: unknown;
  time?: unknown;
} {
  const { info } = sessionEnvelope(data, "session.updated");
  return {
    title: data.title ?? info?.title,
    time: data.time ?? info?.time,
  };
}

export function environmentEventFromSandboxEvent(
  event: SandboxEvent,
  expected: {
    executionId?: string;
    sessionId?: string;
    streamBound?: boolean;
    controlRef?: AgentExactRunControlRef;
    outputSchemaDigest?: string;
    backendType?: string;
  } = {},
): AgentEnvironmentEvent {
  if (!event || typeof event !== "object") {
    throw new Error("Tangle Sandbox emitted a non-object event");
  }
  const record = event as unknown as Record<string, unknown>;
  if (typeof record.type !== "string" || record.type.length === 0) {
    throw new Error("Tangle Sandbox event omitted its type");
  }
  if (record.type.length > 512 || record.type.trim() !== record.type) {
    throw new Error("Tangle Sandbox event type exceeded its bound");
  }
  if (
    !record.data ||
    typeof record.data !== "object" ||
    Array.isArray(record.data)
  ) {
    throw new Error("Tangle Sandbox event omitted its object data");
  }
  if (
    record.id !== undefined &&
    (typeof record.id !== "string" ||
      record.id.length === 0 ||
      record.id.length > 512 ||
      record.id.trim() !== record.id)
  ) {
    throw new Error("Tangle Sandbox event contained an invalid event id");
  }
  const terminal = record.type === "result" || record.type === "done";
  const sourceData = record.data as Record<string, unknown>;
  const data = terminal ? projectAgentTerminalRecord(sourceData) : sourceData;
  const descriptors = Object.getOwnPropertyDescriptors(record);
  if (descriptors.id && "value" in descriptors.id && descriptors.id.value === undefined) delete descriptors.id;
  if (terminal) descriptors.data = { value: data, enumerable: true, configurable: true, writable: true };
  const providerEvent = Object.create(Object.getPrototypeOf(record), descriptors) as Record<string, unknown>;
  assertBoundedRecord(providerEvent);
  if (Object.prototype.hasOwnProperty.call(data, "contextTransferReceipt")) {
    throw new Error(
      "Tangle Sandbox emitted an unsolicited context transfer receipt",
    );
  }
  // A bound public stream can carry the adapter's resume key in session.updated.
  // It is content, not evidence of provider-native identity or Runtime ownership.
  // Envelope identities still bind the frame to the expected Runtime session.
  if (record.type === "native.session.observed") {
    throw new Error("Tangle public stream exposed a private native identity event");
  }
  const identity = sandboxEventIdentity(event);
  // A live `raw` frame's data is the harness event itself, whose own sessionID is the
  // harness-native session — backend content, like session.updated's resume key, never a
  // claim about the Runtime session this iterator is bound to. Replay envelopes keep the
  // native id under `event`, so only the live shape needs the exemption (#328).
  const runFrameCarriesPublicResumeKey =
    (expected.streamBound === true && record.type === "session.updated") ||
    record.type === "raw";
  const identityBearingSessionIds = carriedSessionIds(
    runFrameCarriesPublicResumeKey
      ? { envelopeSessionId: identity.envelopeSessionId }
      : identity,
  );
  if (expected.executionId !== undefined) {
    if (identity.executionId === undefined && expected.streamBound !== true) {
      throw new Error(
        "Tangle exact session event arrived without an executionId",
      );
    }
    if (
      identity.executionId !== undefined &&
      identity.executionId !== expected.executionId
    ) {
      throw new Error(
        "Tangle exact session event identified a different executionId",
      );
    }
  }
  if (expected.sessionId !== undefined) {
    if (identityBearingSessionIds.length === 0 && expected.streamBound !== true) {
      throw new Error("Tangle exact session event arrived without a sessionId");
    }
    for (const value of identityBearingSessionIds) {
      if (value !== expected.sessionId) {
        throw new Error(
          "Tangle exact session event identified a different sessionId",
        );
      }
    }
  }
  // The Sidecar owns this top-level journal event. Harness frames retain type "raw",
  // including frames whose nested content resembles a control acknowledgement.
  if (record.type === "session.model_change") {
    const properties = sessionEnvelope(data, record.type).properties ?? data;
    const request = AgentRunModelChangeRequestSchema.parse(properties.request);
    const acknowledgement = AgentRunModelChangeAcknowledgementSchema.parse(properties.acknowledgement);
    if (properties.sessionId !== request.run.sessionId || properties.executionId !== request.run.executionId ||
      (expected.controlRef && !sameAgentRunControlRef(request.run, expected.controlRef)) ||
      !agentRunModelChangeAcknowledgementMatchesRequest(request, acknowledgement)) {
      throw new Error("Tangle model change journal event does not match its execution or request");
    }
    return {
      type: record.type,
      data: { sessionId: request.run.sessionId, executionId: request.run.executionId, request, acknowledgement },
      ...(typeof record.id === "string" ? { id: record.id } : {}),
      providerEvent,
    };
  }
  const usage = tokenUsageFromData(data);
  const declaredModes = [record.usageMode, data.usageMode].filter((mode) => mode !== undefined);
  const unreported = declaredModes[0] === "unreported";
  const validUsageModes = unreported
    ? terminal &&
      data.tokensKnown === false &&
      usage === undefined &&
      data.usage === undefined &&
      data.tokenUsage === undefined &&
      data.costUsd === undefined &&
      data.totalCostUsd === undefined &&
      declaredModes.every((mode) => mode === "unreported")
    : declaredModes.every((mode) => mode === "delta" || mode === "cumulative") &&
      (declaredModes.length !== 2 || declaredModes[0] === declaredModes[1]);
  if (!validUsageModes) {
    throw new Error("Tangle Sandbox event contained invalid or conflicting usage modes");
  }
  // Agent Container's unreported terminal carries no measured usage and has no
  // delta/cumulative semantics. Other terminal receipts default to cumulative.
  const usageMode = unreported
    ? undefined
    : declaredModes[0] as AgentEnvironmentEvent["usageMode"] ??
      (terminal ? "cumulative" : undefined);
  const receipt = record.type === "raw" ? nativeStructuredReceipt(data) : undefined;
  // Preserve the public resume key without promoting it to native attribution.
  const normalized: StreamEvent | undefined = receipt && expected.backendType !== undefined
    ? { type: "raw", backend: expected.backendType, event: { type: "structured_output", data: receipt } }
    : normalizeSandboxEvent(record.type, data, identity);
  let eventData = receipt ? bindStructuredReceipt(data, receipt.schemaDigest, expected) : data;
  if (record.type === "stream.terminal" && typeof record.id === "string") {
    // Sidecar positions this announcement at the last journal record it delivered.
    // Give the announcement its own replay-stable identity and keep the SSE resume position.
    const cursor = agreedIdentifier([record.id, data.cursor, record.cursor], "Tangle terminal cursor");
    const eventId = agreedIdentifier([data.eventId, record.eventId], "Tangle terminal eventId")
      ?? `stream.terminal:${record.id}`;
    eventData = { ...data, eventId, cursor };
  }
  return {
    type: record.type,
    data: eventData,
    ...(typeof record.id === "string" ? { id: record.id } : {}),
    ...(normalized ? { normalized } : {}),
    // Absent rather than zeroed: an event that reported no usage must not
    // contribute a total to whatever sums these events.
    ...(usage ? { usage } : {}),
    ...(usageMode === undefined ? {} : { usageMode }),
    // A terminal projection is not the complete native event. The source is
    // available through exact session/execution evidence, including tool history.
    ...(!terminal ? { providerEvent } : {}),
  };
}

function nativeStructuredReceipt(data: EventRecord) {
  const wrapped = sessionEnvelope(data, "raw").properties?.event ?? data.event;
  const native = data.type === "structured_output" ? data : wrapped;
  if (
    native !== null && typeof native === "object" && !Array.isArray(native) &&
    (native as EventRecord).type === "structured_output"
  ) {
    return agentStructuredOutputReceiptSchema.parse((native as EventRecord).data);
  }
}

function bindStructuredReceipt(
  data: EventRecord,
  schemaDigest: string,
  expected: { controlRef?: AgentExactRunControlRef; outputSchemaDigest?: string; backendType?: string },
): EventRecord {
  const { controlRef: control, outputSchemaDigest, backendType } = expected;
  const { properties, info } = sessionEnvelope(data, "raw");
  if (backendType !== undefined && [data.backend, properties?.backend, info?.backend]
      .some((claim) => claim !== undefined && claim !== backendType)) {
    throw new Error("Tangle structured output disagreed with its retained backend");
  }
  if (outputSchemaDigest !== undefined && schemaDigest !== outputSchemaDigest) {
    throw new Error("Tangle structured output differs from the retained outputSchema digest");
  }
  if (!control || outputSchemaDigest === undefined) return data;
  // The exact replay endpoint is opened with the accepted run control ref.
  // Its raw frame omits the normal data envelope; any explicit claim must agree.
  const identity = { runId: control.runId, executionId: control.executionId, sessionId: control.sessionId };
  for (const [key, value] of Object.entries(identity)) {
    if ([data[key], properties?.[key], info?.[key]].some((claim) => claim !== undefined && claim !== value)) {
      throw new Error(`Tangle structured output disagreed with its retained ${key}`);
    }
  }
  return { ...data, ...identity };
}

function normalizeSandboxEvent(
  type: string,
  data: Record<string, unknown>,
  identity: SandboxEventIdentity,
): StreamEvent | undefined {
  const sessionId = identity.sessionId;
  const supplied = data.normalized;
  if (supplied !== undefined) {
    const parsed = CanonicalStreamEventSchema.safeParse(supplied);
    if (!parsed.success) {
      throw new Error("Tangle Sandbox emitted an invalid normalized event");
    }
    if (parsed.data.type !== type) {
      throw new Error(
        `Tangle Sandbox normalized event type "${parsed.data.type}" does not match transport type "${type}"`,
      );
    }
    if (parsed.data.type === "raw" && (parsed.data.event as EventRecord | undefined)?.type === "structured_output") {
      throw new Error("Tangle structured output must come from a native raw frame");
    }
    // A supplied block is a field of the frame, so it repeats a session id one
    // of the frame's own positions carries and introduces none of its own. Each
    // position it can repeat is already bound: the check above compared every
    // position that names the runtime session, and the run-frame position of a
    // stream-bound `session.updated` holds the public resume key the computed
    // block carries too. A frame that carries no session id can supply none either.
    if (parsed.data.type === "session.updated") {
      if (!carriedSessionIds(identity).includes(parsed.data.sessionId)) {
        throw new Error(
          "Tangle Sandbox normalized event named a session the frame does not carry",
        );
      }
    }
    return parsed.data;
  }

  switch (type) {
    case "status": {
      const status = statusFromSandboxValue(data.status);
      if (!status) return undefined;
      return {
        type: "status",
        status,
        ...detailFromSandboxData(data),
      };
    }
    case "message.part.updated": {
      const candidate = {
        type,
        ...(data.part !== undefined ? { part: data.part } : {}),
        ...(typeof data.delta === "string" ? { delta: data.delta } : {}),
      };
      const parsed = CanonicalStreamEventSchema.safeParse(candidate);
      return parsed.success ? parsed.data : undefined;
    }
    case "tool-heartbeat":
      return parseCanonical({
        type,
        toolName: data.toolName,
        partId: data.partId,
        elapsedMs: data.elapsedMs,
      });
    case "tool-slow":
      return parseCanonical({
        type,
        toolName: data.toolName,
        partId: data.partId,
        elapsedMs: data.elapsedMs,
        thresholdMs: data.thresholdMs,
      });
    case "model-processing":
      return parseCanonical({
        type,
        phase: data.phase,
        ...(typeof data.toolName === "string" ? { toolName: data.toolName } : {}),
        ...(typeof data.elapsedMs === "number" ? { elapsedMs: data.elapsedMs } : {}),
      });
    case "warning":
      return parseCanonical({
        type,
        code: data.code,
        message: data.message,
      });
    case "session.updated": {
      const content = sessionUpdateContent(data);
      return parseCanonical({
        type,
        sessionId,
        ...(typeof content.title === "string" ? { title: content.title } : {}),
        ...(content.time !== undefined ? { time: content.time } : {}),
      });
    }
    case "interaction":
      return parseCanonical({ type, request: data.request });
    case "interaction.cancel":
      return parseCanonical({
        type,
        id: data.id,
        ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
      });
    case "plan.submitted":
      return parseCanonical({ type, plan: data.plan });
    case "result":
    case "done":
    default:
      // These transport frames carry terminal/result data, but they are not
      // members of the provider-neutral canonical event union. The exact
      // result endpoint remains the authoritative result surface.
      return undefined;
  }
}

function parseCanonical(value: unknown): StreamEvent | undefined {
  const parsed = CanonicalStreamEventSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function statusFromSandboxValue(value: unknown): StreamStatus | undefined {
  if (typeof value !== "string") return undefined;
  switch (value) {
    case "started":
    case "queued":
      return "started";
    case "processing":
    case "running":
      return "processing";
    case "completed":
    case "success":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return undefined;
  }
}

function detailFromSandboxData(
  data: Record<string, unknown>,
): { detail?: string } {
  const detail = [data.detail, data.error, data.message].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return detail === undefined ? {} : { detail };
}

function assertBoundedRecord(value: Record<string, unknown>): void {
  const parsed = boundedEventContentRecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("Tangle Sandbox event exceeded its JSON content bound", { cause: parsed.error });
  }
}
