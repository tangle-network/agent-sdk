import type {
  AgentEnvironmentCapabilities,
  AgentTurnInput,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import {
  AgentNativeContextContinuationResultSchema,
  AgentNativeContextContinuationAdmissionSchema,
  AgentExactRunControlRefSchema,
  NativeContextBoundaryProofSchema,
  NativeContextContinuationRequestSchema,
  RequestedInteractionsSchema,
  agentNativeContextContinuationResultMatchesRequest,
  agentNativeContextContinuationAdmissionMatchesRequest,
  canonicalCandidateDigest,
  nativeContextContinuationTurnDigest,
  sameAgentRunControlRef,
  type AgentExactRunControlRef,
  type AgentNativeContextContinuationAdmission,
  type AgentNativeContextContinuationOptions,
  type AgentNativeContextContinuationResult,
  type AgentProfile,
  type Sha256Digest,
  type NativeContextBoundaryProof,
  type NativeContextContinuationRequest,
  type RequestedInteractions,
} from "@tangle-network/agent-interface";
import { CliBridgeRequestRejectedError } from "./retained-stream.js";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import type { CliBridgeRun } from "./retained-run-state.js";
import {
  advanceCliBridgeRun,
  exactControlRefForRun,
} from "./retained-run-state.js";
import type { CliBridgeResponse, CliBridgeTransport } from "./transport.js";
import {
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import {
  inlineProfile,
  safeJson,
  resolveBridgeModel,
  toRetainedSessionBody,
  toRetainedTurnBody,
} from "./wire.js";

/** The server-owned native session identity cached by one provider handle. */
export interface CliBridgeNativeSession {
  readonly id: string;
  readonly model: string;
  readonly createRequestDigest: Sha256Digest;
  readonly created: boolean;
}

export type CliBridgeNativeSessionCache = Map<
  string,
  Promise<CliBridgeNativeSession>
>;

const MAX_NATIVE_CONTINUATION_RESPONSE_BYTES = 1_048_576;
const MAX_REMEMBERED_SESSIONS = 1_000;

type CreateFields = ReadonlyMap<string, Sha256Digest>;

/**
 * The digest of each field a provider's sessions were created with. The Bridge answers with one
 * digest over all of them, so only this can name the field that a refused resume changed.
 */
const sessionCreateFields = new WeakMap<CliBridgeProviderOptions, Map<string, CreateFields>>();

/**
 * The route keeps one native runner process per session and proves the whole retained contract.
 *
 * The document decides and no runner name is read: the Bridge publishes `nativeContinuation`
 * only for a backend that starts a native session, and a one-shot backend's document carries
 * retained run control without it.
 */
export function supportsCliBridgeNativeSession(
  capabilities: AgentEnvironmentCapabilities,
): boolean {
  const retainedControl = capabilities.retainedControl;
  return Boolean(
    capabilities.streaming.live &&
      capabilities.streaming.replay &&
      capabilities.streaming.detach &&
      capabilities.streaming.turnIdempotency &&
      capabilities.sessions.continue &&
      retainedControl?.exactRunIdentity &&
      retainedControl.resultIdentity &&
      retainedControl.eventIdentity &&
      retainedControl.cancellationIdempotency &&
      supportsCliBridgeNativeContinuation(capabilities),
  );
}

/**
 * Interactions travel only on a native session whose prompts replay and whose answers are
 * idempotent, the two guarantees the Bridge itself requires of a backend that asks anything.
 */
export function supportsCliBridgeNativeInteractions(
  capabilities: AgentEnvironmentCapabilities,
): boolean {
  const interactions = capabilities.interactions;
  return Boolean(
    interactions !== undefined &&
      interactions.replay === true &&
      interactions.responseIdempotency === true &&
      supportsCliBridgeNativeSession(capabilities),
  );
}

/** Native continuation is exposed only when the Bridge proves both guarantees. */
export function supportsCliBridgeNativeContinuation(
  capabilities: AgentEnvironmentCapabilities,
): boolean {
  return Boolean(
    capabilities.sessions.continue &&
      capabilities.nativeContinuation?.atomicBoundary === true &&
      capabilities.nativeContinuation.requestIdempotency === true,
  );
}

/** Early continuation control is valid only with the complete retained-run contract. */
export function supportsCliBridgeNativeAdmissionControl(
  capabilities: AgentEnvironmentCapabilities,
): boolean {
  const retained = capabilities.retainedControl;
  return Boolean(
    supportsCliBridgeNativeContinuation(capabilities) &&
      capabilities.nativeContinuation?.admissionControl === true &&
      retained?.exactRunIdentity === true &&
      retained.resultIdentity === true &&
      retained.eventIdentity === true &&
      retained.cancellationIdempotency === true,
  );
}

/** Reject posture the selected environment did not advertise before transport use. */
export function assertCliBridgeTurnControls(
  capabilities: AgentEnvironmentCapabilities,
  requested: RequestedInteractions | undefined,
  toolChoice: AgentTurnInput["toolChoice"],
): void {
  if (toolChoice !== undefined && !capabilities.retainedControl?.toolChoiceNone) {
    throw new Error("cli-bridge does not support tool-free retained turns for this environment");
  }
  if (requested === undefined) return;
  const parsed = RequestedInteractionsSchema.parse(requested);
  const advertised = new Set(capabilities.interactions?.kinds ?? []);
  const unsupported = Object.keys(parsed).filter((kind) => !advertised.has(kind));
  if (unsupported.length > 0) {
    throw new Error(
      `cli-bridge environment does not advertise requested interaction kind(s): ${unsupported.join(", ")}`,
    );
  }
}

/** Keep capability discovery and every native turn on one exact model route. */
export function assertCliBridgeTurnModel(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  turn: AgentTurnInput,
  selectedModel: string | undefined,
): void {
  if (selectedModel === undefined) {
    throw new Error("cli-bridge retained execution requires an environment model");
  }
  const requestedModel = resolveBridgeModel(
    options,
    environmentInput,
    turn,
    inlineProfile(environmentInput.profile),
  );
  if (requestedModel !== selectedModel) {
    throw new Error(
      `cli-bridge environment model is ${JSON.stringify(selectedModel)}; create another environment for ${JSON.stringify(requestedModel)}`,
    );
  }
}

/** Read the Bridge-owned exact boundary for the current retained run. */
export async function readCliBridgeNativeContextBoundary(
  options: CliBridgeProviderOptions,
  providerName: string,
  transport: CliBridgeTransport,
  run: CliBridgeRun,
  signal?: AbortSignal,
): Promise<NativeContextBoundaryProof | null> {
  const controlRef = currentCliBridgeControlRef(run, providerName);
  const response = await transport.fetch(
    `${trimSlash(options.baseUrl)}/v1/sessions/${encodeURIComponent(controlRef.sessionId)}`,
    {
      method: "GET",
      headers: requestHeaders(options),
      ...(signal ? { signal } : {}),
    },
  );
  const responseText = await readBoundedCliBridgeResponse(
    response,
    MAX_NATIVE_CONTINUATION_RESPONSE_BYTES,
    signal,
  );
  if (!response.ok) {
    throw new CliBridgeRequestRejectedError(response.status, responseText);
  }
  const parsed = safeJson(responseText);
  if (!parsed) {
    throw new Error("cli-bridge native session boundary response is not a JSON object");
  }
  if (parsed.id !== undefined && parsed.id !== controlRef.sessionId) {
    throw new Error("cli-bridge native session boundary response targets another session");
  }
  if (parsed.context_boundary === null) return null;
  const proof = NativeContextBoundaryProofSchema.safeParse(parsed.context_boundary);
  if (!proof.success) {
    throw new Error("cli-bridge native session returned an invalid context boundary", {
      cause: proof.error,
    });
  }
  assertBoundaryControlRef(proof.data, controlRef);
  return proof.data;
}

/** Send one canonical same-session continuation and advance the live run identity. */
export async function continueCliBridgeNative(
  options: CliBridgeProviderOptions,
  providerName: string,
  transport: CliBridgeTransport,
  run: CliBridgeRun,
  request: NativeContextContinuationRequest,
  continuationOptions: AgentNativeContextContinuationOptions,
  runs: Map<string, CliBridgeRun>,
  admissionControl: boolean,
): Promise<AgentNativeContextContinuationResult> {
  const exactRequest = NativeContextContinuationRequestSchema.parse(request);
  const current = currentCliBridgeControlRef(run, providerName);
  if (!sameAgentRunControlRef(current, exactRequest.run)) {
    throw new Error("cli-bridge native continuation targets another retained run");
  }
  if (
    nativeContextContinuationTurnDigest(continuationOptions.turn) !==
    exactRequest.turnDigest
  ) {
    throw new Error("cli-bridge native continuation turn does not match its request digest");
  }
  if (continuationOptions.onAdmission !== undefined && !admissionControl) {
    throw new Error(
      "cli-bridge native continuation does not advertise early admission control",
    );
  }
  const operation = continuationSignal(continuationOptions);
  const endpoint = `${trimSlash(options.baseUrl)}/v1/sessions/${encodeURIComponent(exactRequest.run.sessionId)}/continue`;
  const body = JSON.stringify({ request: exactRequest, turn: continuationOptions.turn });
  const requestInit = {
    method: "POST" as const,
    headers: requestHeaders(options),
    body,
    ...(operation.signal ? { signal: operation.signal } : {}),
  };
  try {
    operation.signal?.throwIfAborted();
    const response = await transport.fetch(
      continuationOptions.onAdmission === undefined
        ? endpoint
        : `${endpoint}?return=admission`,
      requestInit,
    );
    const responseText = await readBoundedCliBridgeResponse(
      response,
      MAX_NATIVE_CONTINUATION_RESPONSE_BYTES,
      operation.signal,
    );
    if (continuationOptions.onAdmission !== undefined && response.status === 202) {
      const admission = parseNativeContinuationAdmission(responseText);
      assertContinuationAdmissionBinding(exactRequest, admission);
      assertContinuationAdmissionHeaders(response, admission.controlRef);
      advanceCliBridgeRun(run, admission.controlRef, providerName, runs);
      continuationOptions.onAdmission(admission.controlRef);

      operation.signal?.throwIfAborted();
      const terminalResponse = await transport.fetch(endpoint, requestInit);
      const terminalText = await readBoundedCliBridgeResponse(
        terminalResponse,
        MAX_NATIVE_CONTINUATION_RESPONSE_BYTES,
        operation.signal,
      );
      return acceptNativeContinuationResult(
        terminalResponse,
        terminalText,
        exactRequest,
        run,
        providerName,
        runs,
      );
    }
    const outcome = parseNativeContinuationResult(responseText);
    if (
      continuationOptions.onAdmission !== undefined &&
      (outcome.acknowledgement.status === "accepted" ||
        outcome.acknowledgement.status === "replayed")
    ) {
      throw new Error(
        "cli-bridge native continuation omitted its advertised early admission",
      );
    }
    return acceptParsedNativeContinuationResult(
      response,
      outcome,
      exactRequest,
      run,
      providerName,
      runs,
    );
  } finally {
    operation.dispose();
  }
}

function acceptNativeContinuationResult(
  response: CliBridgeResponse,
  responseText: string,
  request: NativeContextContinuationRequest,
  run: CliBridgeRun,
  providerName: string,
  runs: Map<string, CliBridgeRun>,
): AgentNativeContextContinuationResult {
  return acceptParsedNativeContinuationResult(
    response,
    parseNativeContinuationResult(responseText),
    request,
    run,
    providerName,
    runs,
  );
}

function acceptParsedNativeContinuationResult(
  response: CliBridgeResponse,
  outcome: AgentNativeContextContinuationResult,
  exactRequest: NativeContextContinuationRequest,
  run: CliBridgeRun,
  providerName: string,
  runs: Map<string, CliBridgeRun>,
): AgentNativeContextContinuationResult {
  assertContinuationAcknowledgementBinding(exactRequest, outcome);
  if (
    outcome.acknowledgement.status === "accepted" ||
    outcome.acknowledgement.status === "replayed"
  ) {
    if (
      !agentNativeContextContinuationResultMatchesRequest(exactRequest, outcome)
    ) {
      throw new Error(
        "cli-bridge native continuation returned an acknowledgement for another request",
      );
    }
    if (!response.ok) {
      throw new Error(
        `cli-bridge native continuation returned HTTP ${response.status} for an accepted result`,
      );
    }
    if (!("controlRef" in outcome)) {
      throw new Error("cli-bridge native continuation omitted its current control reference");
    }
    advanceCliBridgeRun(run, outcome.controlRef, providerName, runs);
  }
  return outcome;
}

function parseNativeContinuationAdmission(
  value: string,
): AgentNativeContextContinuationAdmission {
  const parsed = safeJson(value);
  try {
    return AgentNativeContextContinuationAdmissionSchema.parse(parsed);
  } catch (error) {
    throw new Error("cli-bridge native continuation returned an invalid admission", {
      cause: error,
    });
  }
}

function assertContinuationAdmissionBinding(
  request: NativeContextContinuationRequest,
  admission: AgentNativeContextContinuationAdmission,
): void {
  if (!agentNativeContextContinuationAdmissionMatchesRequest(request, admission)) {
    throw new Error("cli-bridge native continuation admission is not bound to the request");
  }
}

function assertContinuationAdmissionHeaders(
  response: CliBridgeResponse,
  controlRef: AgentExactRunControlRef,
): void {
  const expected = new Map<string, string>([
    ["x-run-id", controlRef.runId],
    ["x-run-request-digest", controlRef.requestDigest],
    ["x-run-provider", controlRef.provider],
    ["x-run-environment-id", controlRef.environmentId],
    ["x-run-session-id", controlRef.sessionId],
    ["x-run-execution-id", controlRef.executionId],
    ["location", `/v1/runs/${encodeURIComponent(controlRef.runId)}`],
  ]);
  for (const [name, value] of expected) {
    if (response.headers.get(name) !== value) {
      throw new Error(`cli-bridge native continuation admission has invalid ${name}`);
    }
  }
}

function currentCliBridgeControlRef(
  run: CliBridgeRun,
  providerName: string,
): AgentExactRunControlRef {
  if (run.controlRef !== undefined) {
    const controlRef = AgentExactRunControlRefSchema.parse(run.controlRef);
    if (!sameAgentRunControlRef(controlRef, exactControlRefForRun(run, providerName))) {
      throw new Error("cli-bridge retained run has a conflicting control reference");
    }
    return controlRef;
  }
  const controlRef = exactControlRefForRun(run, providerName);
  run.controlRef = controlRef;
  return controlRef;
}

function assertBoundaryControlRef(
  proof: NativeContextBoundaryProof,
  controlRef: AgentExactRunControlRef,
): void {
  if (
    proof.runId !== controlRef.runId ||
    proof.provider !== controlRef.provider ||
    proof.environmentId !== controlRef.environmentId ||
    proof.sessionId !== controlRef.sessionId ||
    proof.executionId !== controlRef.executionId ||
    proof.requestDigest !== controlRef.requestDigest
  ) {
    throw new Error("cli-bridge native session boundary does not bind to the retained run");
  }
}

function parseNativeContinuationResult(
  value: string,
): AgentNativeContextContinuationResult {
  const parsed = safeJson(value);
  try {
    return AgentNativeContextContinuationResultSchema.parse(parsed);
  } catch (error) {
    throw new Error("cli-bridge native continuation returned an invalid result", {
      cause: error,
    });
  }
}

function assertContinuationAcknowledgementBinding(
  request: NativeContextContinuationRequest,
  outcome: AgentNativeContextContinuationResult,
): void {
  const acknowledgement = outcome.acknowledgement;
  if (
    acknowledgement.operationId !== request.operationId ||
    acknowledgement.requestDigest !== request.requestDigest ||
    acknowledgement.historyMessagesSent !== 0
  ) {
    throw new Error("cli-bridge native continuation acknowledgement is not bound to the request");
  }
  if (acknowledgement.actualBoundary !== undefined) {
    assertBoundaryControlRef(acknowledgement.actualBoundary, request.run);
  }
}

function continuationSignal(options: AgentNativeContextContinuationOptions): {
  signal?: AbortSignal;
  dispose: () => void;
} {
  const timeoutMs = options.timeoutMs;
  if (
    timeoutMs !== undefined &&
    (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647)
  ) {
    throw new Error("native continuation timeoutMs must be an integer from 0 through 2147483647");
  }
  if (timeoutMs === undefined) {
    return { signal: options.signal, dispose: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("native continuation timed out", "TimeoutError"));
  }, timeoutMs);
  const signal = options.signal === undefined
    ? controller.signal
    : AbortSignal.any([options.signal, controller.signal]);
  return {
    signal,
    dispose: () => clearTimeout(timer),
  };
}

interface NativeSessionView extends CliBridgeNativeSession {}

/**
 * Create or reuse the server's retained native session for one external id.
 *
 * The cache stores the promise so concurrent first turns cannot create two
 * native sessions for the same id.
 */
export async function ensureCliBridgeNativeSession(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  turn: AgentTurnInput,
  sessionId: string,
  transport: CliBridgeTransport,
  sessions: CliBridgeNativeSessionCache,
  signal?: AbortSignal,
): Promise<CliBridgeNativeSession> {
  const profile = inlineProfile(environmentInput.profile);
  const model = resolveBridgeModel(options, environmentInput, turn, profile);
  const existing = sessions.get(sessionId);
  if (existing) {
    const session = await existing;
    assertNativeSessionModel(session, model);
    return session;
  }

  const pending = createCliBridgeNativeSession(
    options,
    environmentInput,
    profile,
    sessionId,
    model,
    transport,
    signal,
  );
  sessions.set(sessionId, pending);
  try {
    const session = await pending;
    assertNativeSessionModel(session, model);
    return session;
  } catch (error) {
    if (sessions.get(sessionId) === pending) sessions.delete(sessionId);
    throw error;
  }
}

async function createCliBridgeNativeSession(
  options: CliBridgeProviderOptions,
  environmentInput: CreateAgentEnvironmentInput,
  profile: AgentProfile | undefined,
  sessionId: string,
  model: string,
  transport: CliBridgeTransport,
  signal?: AbortSignal,
): Promise<CliBridgeNativeSession> {
  const body = toRetainedSessionBody(options, environmentInput, profile, sessionId, model);
  // Bridge excludes process-ephemeral attachments from the retained create identity.
  const { runtime_attachments: _attachments, ...createIdentity } = body;
  const request: CliBridgeSessionRequest = {
    sessionId,
    model,
    digests: [
      canonicalCandidateDigest(createIdentity),
      // Releases up to 2.0.45 sent the environment's metadata too, and the Bridge keeps their sessions.
      ...(environmentInput.metadata === undefined
        ? []
        : [canonicalCandidateDigest({ ...createIdentity, metadata: environmentInput.metadata })]),
    ],
    fields: new Map(
      Object.entries(createIdentity).map(([field, value]) => [field, canonicalCandidateDigest(value)]),
    ),
  };
  const url = `${trimSlash(options.baseUrl)}/v1/sessions`;
  const init = {
    method: "POST" as const,
    headers: requestHeaders(options),
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  };
  const response = await transport.fetch(url, init);
  if (response.status === 409) {
    return recoverConflictingNativeSession(options, request, transport, signal, response);
  }
  if (!response.ok) {
    throw new CliBridgeRequestRejectedError(
      response.status,
      await readBoundedCliBridgeResponse(
        response,
        MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
        signal,
      ),
    );
  }
  return parseNativeSessionView(
    options,
    await readBoundedCliBridgeResponse(
      response,
      MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
      signal,
    ),
    request,
    response.status === 201,
  );
}

/** What one environment asks of a session, whether it creates the session or finds it there. */
interface CliBridgeSessionRequest {
  readonly sessionId: string;
  readonly model: string;
  readonly digests: readonly Sha256Digest[];
  readonly fields: CreateFields;
}

function rememberSessionFields(
  options: CliBridgeProviderOptions,
  { sessionId, fields }: CliBridgeSessionRequest,
): void {
  const remembered = sessionCreateFields.get(options) ?? new Map<string, CreateFields>();
  sessionCreateFields.set(options, remembered);
  remembered.set(sessionId, fields);
  const oldest = remembered.keys().next();
  if (remembered.size > MAX_REMEMBERED_SESSIONS && !oldest.done) remembered.delete(oldest.value);
}

/** Say what a session keeps for its whole life, and which part of it this request changes. */
function differentCreateRequest(
  options: CliBridgeProviderOptions,
  { sessionId, fields }: CliBridgeSessionRequest,
): string {
  const before = sessionCreateFields.get(options)?.get(sessionId);
  const changed = before === undefined ? [] : [...new Set([...before.keys(), ...fields.keys()])]
    .filter((field) => before.get(field) !== fields.get(field));
  const difference = changed.length > 0
    ? `${changed.join(", ")} changed`
    : "cwd, execution, mode, interaction_policy, agent_profile, env or provider_options differs";
  return `cli-bridge retained session ${JSON.stringify(sessionId)} was created with another request: ${difference}. A session keeps what it was created with; use a new session id to change it.`;
}

async function recoverConflictingNativeSession(
  options: CliBridgeProviderOptions,
  request: CliBridgeSessionRequest,
  transport: CliBridgeTransport,
  signal: AbortSignal | undefined,
  conflictResponse: CliBridgeResponse,
): Promise<CliBridgeNativeSession> {
  const { sessionId } = request;
  const conflict = safeJson(await readBoundedCliBridgeResponse(
    conflictResponse,
    MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
    signal,
  ))?.error;
  const response = await transport.fetch(
    `${trimSlash(options.baseUrl)}/v1/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "GET",
      headers: requestHeaders(options),
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    const recovery = await readBoundedCliBridgeResponse(
      response,
      MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
      signal,
    );
    // The Bridge binds a session id to the API that first used it. An id whose earlier turns
    // ran one process per turn is no native session, so there is nothing to recover: the
    // caller continues that conversation under a new session id.
    const reason = conflict !== null && typeof conflict === "object"
      ? conflict as { type?: unknown; message?: unknown }
      : undefined;
    if (reason?.type === "session_identity_conflict" && typeof reason.message === "string") {
      throw new CliBridgeRequestRejectedError(
        409,
        `session ${JSON.stringify(sessionId)} cannot start a native session: ${reason.message}`,
      );
    }
    throw new CliBridgeRequestRejectedError(
      response.status,
      `session ${JSON.stringify(sessionId)} could not be recovered: ${recovery}`,
    );
  }
  return parseNativeSessionView(
    options,
    await readBoundedCliBridgeResponse(
      response,
      MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
      signal,
    ),
    request,
    false,
  );
}

function parseNativeSessionView(
  options: CliBridgeProviderOptions,
  value: string,
  request: CliBridgeSessionRequest,
  created: boolean,
): NativeSessionView {
  const { sessionId: expectedId, model: expectedModel } = request;
  const parsed = safeJson(value);
  const id = parsed?.id;
  const model = parsed?.model;
  const digest = parsed?.create_request_digest;
  const parsedDigest = AgentExactRunControlRefSchema.shape.requestDigest.safeParse(digest);
  if (
    typeof id !== "string" ||
    typeof model !== "string" ||
    !parsedDigest.success
  ) {
    throw new Error("cli-bridge retained session returned an invalid session view");
  }
  if (id !== expectedId) {
    throw new Error(
      `cli-bridge returned session ${JSON.stringify(id)} for requested session ${JSON.stringify(expectedId)}`,
    );
  }
  if (model !== expectedModel) {
    throw new Error(
      `cli-bridge retained session ${JSON.stringify(expectedId)} is bound to model ${JSON.stringify(model)}`,
    );
  }
  if (!request.digests.includes(parsedDigest.data)) {
    throw new Error(differentCreateRequest(options, request));
  }
  // A matching digest proves these fields, whether this process created the session or found it.
  rememberSessionFields(options, request);
  return {
    id,
    model,
    createRequestDigest: parsedDigest.data,
    created,
  };
}

function assertNativeSessionModel(
  session: CliBridgeNativeSession,
  expectedModel: string,
): void {
  if (session.model !== expectedModel) {
    throw new Error(
      `cli-bridge retained session ${JSON.stringify(session.id)} cannot change model from ${JSON.stringify(session.model)} to ${JSON.stringify(expectedModel)}`,
    );
  }
}

/** Admit one native retained turn and bind its server digest to the run. */
export async function beginCliBridgeNativeTurn(
  options: CliBridgeProviderOptions,
  providerName: string,
  environmentInput: CreateAgentEnvironmentInput,
  turn: AgentTurnInput,
  run: CliBridgeRun,
  transport: CliBridgeTransport,
  sessions: CliBridgeNativeSessionCache,
  signal?: AbortSignal,
  onAdmission?: () => void,
): Promise<void> {
  if (!run.sessionId) {
    throw new Error("cli-bridge native retained turns require a session id");
  }
  const body = toRetainedTurnBody(turn, run, providerName, environmentInput);
  const nativeSession = await ensureCliBridgeNativeSession(
    options,
    environmentInput,
    turn,
    run.sessionId,
    transport,
    sessions,
    signal,
  );
  const response = await transport.fetch(
    `${trimSlash(options.baseUrl)}/v1/sessions/${encodeURIComponent(run.sessionId)}/turns`,
    {
      method: "POST",
      headers: requestHeaders(options),
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    throw new CliBridgeRequestRejectedError(
      response.status,
      await readBoundedCliBridgeResponse(
        response,
        MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
        signal,
      ),
    );
  }
  onAdmission?.();
  const parsed = safeJson(await readBoundedCliBridgeResponse(
    response,
    MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
    signal,
  ));
  const responseSession = parsed?.session;
  const responseRun = parsed?.run;
  const responseSessionId =
    responseSession && typeof responseSession === "object"
      ? (responseSession as Record<string, unknown>).id
      : undefined;
  const responseSessionModel =
    responseSession && typeof responseSession === "object"
      ? (responseSession as Record<string, unknown>).model
      : undefined;
  const responseSessionDigest =
    responseSession && typeof responseSession === "object"
      ? (responseSession as Record<string, unknown>).create_request_digest
      : undefined;
  const parsedSessionDigest = AgentExactRunControlRefSchema.shape.requestDigest.safeParse(
    responseSessionDigest,
  );
  const runId = responseRun && typeof responseRun === "object"
    ? (responseRun as Record<string, unknown>).id
    : undefined;
  const responseSessionIdFromRun = responseRun && typeof responseRun === "object"
    ? (responseRun as Record<string, unknown>).sessionId
    : undefined;
  const executionId = responseRun && typeof responseRun === "object"
      ? (responseRun as Record<string, unknown>).executionId
      : undefined;
  const responseProvider = responseRun && typeof responseRun === "object"
    ? (responseRun as Record<string, unknown>).provider
    : undefined;
  const responseEnvironmentId = responseRun && typeof responseRun === "object"
    ? (responseRun as Record<string, unknown>).environmentId
    : undefined;
  const requestDigestValue = responseRun && typeof responseRun === "object"
    ? (responseRun as Record<string, unknown>).requestDigest
    : undefined;
  const requestDigest = AgentExactRunControlRefSchema.shape.requestDigest.safeParse(
    requestDigestValue,
  );
  if (
    !parsed ||
    typeof responseSessionId !== "string" ||
    responseSessionId !== run.sessionId ||
    responseSessionModel !== nativeSession.model ||
    !parsedSessionDigest.success ||
    parsedSessionDigest.data !== nativeSession.createRequestDigest ||
    typeof runId !== "string" ||
    runId !== run.id ||
    typeof responseSessionIdFromRun !== "string" ||
    responseSessionIdFromRun !== run.sessionId ||
    typeof executionId !== "string" ||
    executionId !== run.executionId ||
    responseProvider !== providerName ||
    responseEnvironmentId !== run.environmentId ||
    !requestDigest.success
  ) {
    throw new Error("cli-bridge retained turn returned mismatched run coordinates");
  }
  if (run.requestDigest !== undefined && run.requestDigest !== requestDigest.data) {
    throw new Error("cli-bridge retained turn changed the admitted request digest");
  }
  run.requestDigest = requestDigest.data;
  run.controlRef = exactControlRefForRun(run, providerName);
}
