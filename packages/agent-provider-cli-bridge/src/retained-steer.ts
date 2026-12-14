import {
  AgentRunSteerAcknowledgementSchema,
  AgentRunSteerRequestSchema,
  canonicalCandidateDigest,
  sameAgentRunControlRef,
  type AgentRunSteerAcknowledgement,
  type AgentRunSteerRequest,
} from "@tangle-network/agent-interface";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import { cliBridgeCancellationSignal, waitForOperation } from "./retained-control.js";
import type { CliBridgeRun } from "./retained-run-state.js";
import type { CliBridgeTransport } from "./transport.js";
import {
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import { safeJson } from "./wire.js";

const MAX_STEER_RECEIPTS = 1_024;

/**
 * Operations this environment handle already saw the Bridge accept, by operation id.
 *
 * The Bridge answers a repeated operation with its stored acknowledgement and no replay mark,
 * so the handle that sent both is the only place the second answer can be told apart.
 */
export type CliBridgeSteerReceipts = Map<string, string>;

type SteerStatus = AgentRunSteerAcknowledgement["status"];

/**
 * How each Bridge outcome reads on the canonical acknowledgement.
 *
 * `unknown_run` covers a run that ended and a runner whose native session takes no steering:
 * in both, nothing live will read the message. `cancelled` is a run stopped while the message
 * was in flight. `pending` and `effect_unknown` are the Bridge refusing to say the message
 * landed, and the caller must not resend it under a new operation id.
 */
const STEER_STATUS: Readonly<Record<string, SteerStatus>> = {
  accepted: "queued",
  conflict: "conflict",
  unknown_run: "not_live",
  cancelled: "not_live",
  capability_denied: "unsupported",
  pending: "unknown",
  effect_unknown: "unknown",
};

/**
 * Send text to the running turn of one native retained session.
 *
 * The Bridge keys the operation on its id and the exact request, so a caller retries a thrown
 * transport failure with the same id and the runner still reads the message once. The Bridge has
 * no interrupting steer: `interrupt: true` answers `unsupported` and sends nothing.
 */
export async function steerCliBridgeRun(
  options: CliBridgeProviderOptions,
  transport: CliBridgeTransport,
  run: CliBridgeRun,
  request: AgentRunSteerRequest,
  receipts: CliBridgeSteerReceipts,
  signal?: AbortSignal,
): Promise<AgentRunSteerAcknowledgement> {
  const exact = AgentRunSteerRequestSchema.parse(request);
  if (!run.controlRef || !sameAgentRunControlRef(run.controlRef, exact.run)) {
    throw new Error("cli-bridge steer targets another retained run");
  }
  const requestDigest = canonicalCandidateDigest(exact);
  const acknowledge = (status: SteerStatus): AgentRunSteerAcknowledgement =>
    AgentRunSteerAcknowledgementSchema.parse({
      operationId: exact.operationId,
      run: exact.run,
      requestDigest,
      status,
    });
  if (exact.interrupt) return acknowledge("unsupported");
  signal?.throwIfAborted();
  const timeoutSignal = cliBridgeCancellationSignal(options);
  const operationSignal = signal === undefined
    ? timeoutSignal
    : AbortSignal.any([signal, timeoutSignal]);
  const response = await waitForOperation(transport.fetch(
    `${trimSlash(options.baseUrl)}/v1/sessions/${encodeURIComponent(exact.run.sessionId)}/steer`,
    {
      method: "POST",
      headers: requestHeaders(options),
      body: JSON.stringify({
        operationId: exact.operationId,
        run: exact.run,
        message: exact.message,
      }),
      signal: operationSignal,
    },
  ), operationSignal);
  const responseText = await waitForOperation(
    readBoundedCliBridgeResponse(
      response,
      MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
      operationSignal,
    ),
    operationSignal,
  );
  // Every outcome the Bridge decided carries its acknowledgement, whatever the HTTP status.
  // A body that is not one (an unknown session, a refused request, a route an older Bridge
  // lacks) decided nothing about this operation, so it is a failure the caller may retry.
  const body = safeJson(responseText);
  const status = typeof body?.status === "string" ? STEER_STATUS[body.status] : undefined;
  if (
    body === null ||
    status === undefined ||
    body.kind !== "steer" ||
    body.operationId !== exact.operationId ||
    body.sessionId !== exact.run.sessionId ||
    body.runId !== exact.run.runId
  ) {
    throw new Error(`cli-bridge steer ${response.status}: ${responseText}`);
  }
  if (status !== "queued") return acknowledge(status);
  if (receipts.get(exact.operationId) === requestDigest) return acknowledge("replayed");
  receipts.set(exact.operationId, requestDigest);
  if (receipts.size > MAX_STEER_RECEIPTS) {
    const oldest = receipts.keys().next();
    if (!oldest.done) receipts.delete(oldest.value);
  }
  return acknowledge("queued");
}
