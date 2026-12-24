import { MODEL_SEND_BUDGET_METADATA_KEY } from "./tangle-create-options.js";
import { requireNativeCaptureProof } from "./tangle-native-capture-proof.js";
import type {
  AgentWorkspaceBranching,
  ConfidentialAttestation,
  ConfidentialExecutionEnvironment,
  ForkedEnvironmentRef,
  WorkspaceCheckpointLookupResult,
  WorkspaceCheckpointRef,
  WorkspaceCheckpointRequest,
  WorkspaceCheckpointResult,
  WorkspaceCleanupAcknowledgement,
  WorkspaceCleanupRequest,
  WorkspaceForkLookupResult,
  WorkspaceForkRequest,
  WorkspaceForkResult,
  WorkspaceKeptSourceCleanupResult,
  WorkspaceOperationLookupRequest,
} from "@tangle-network/agent-interface";
import {
  ConfidentialAttestationSchema,
  ConfidentialExecutionRequestSchema,
  ForkedEnvironmentRefSchema,
  WorkspaceCheckpointRequestSchema,
  WorkspaceCleanupAcknowledgementSchema,
  WorkspaceCleanupRequestSchema,
  WorkspaceForkRequestSchema,
  WorkspaceOperationLookupRequestSchema,
  WorkspaceCheckpointResultSchema,
  WorkspaceCheckpointLookupResultSchema,
  WorkspaceForkResultSchema,
  WorkspaceForkLookupResultSchema,
  canonicalCandidateDigest,
  confidentialExecutionVerified,
  sha256Bytes,
} from "@tangle-network/agent-interface";
import {
  awaitWithSignal,
  boundedIdentifier,
  boundedString,
  MAX_STRING_LENGTH,
  cloneJson,
  safeIdentifier,
  safeString,
} from "./tangle-contract-safety.js";
import { encodeTangleConfidentialAttestationQuote } from "./tangle-confidential-attestation.js";
import type {
  SandboxClientLike,
  SandboxDeleteAcknowledgementLike,
  SandboxInstanceLike,
  SandboxSnapshotDeleteAcknowledgementLike,
  SandboxSnapshotResultLike,
  SandboxTeeAttestationResponseLike,
  TangleConfidentialAttestationVerifier,
} from "./tangle-types.js";
import {
  checkpointMarkerTags,
  forkMarkerMetadata,
  markerBelongsToSource,
  checkpointMarkerBelongsToSource,
  checkpointMarkerFromTags,
  forkMarkerFromMetadata,
} from "./tangle-workspace-markers.js";
import {
  checkpointRecordFromSnapshot,
  validSnapshotResult,
  reconcileCheckpoint,
  findManagedCheckpoint,
  inspectCheckpointResource,
  findForkByKey,
  findForkChildById,
  completeForkChild,
  lookupOutcomeFromSandbox,
  isoDate,
} from "./tangle-workspace-recovery.js";
import type {
  CheckpointRecord,
  CheckpointReconciliation,
} from "./tangle-workspace-recovery.js";

function undecidedCheckpointMessage(
  recovered: Extract<CheckpointReconciliation, { state: "undecided" }>
): string {
  if (recovered.reason === "operation_failed") {
    const id = recovered.operationId ? ` ${recovered.operationId}` : "";
    const code = recovered.providerCode ? ` (${recovered.providerCode})` : "";
    return `Sandbox checkpoint operation${id} failed${code}`;
  }
  return recovered.reason === "inventory_unavailable"
    ? "Sandbox checkpoint inventory is unavailable"
    : "Sandbox checkpoint metadata is invalid";
}

interface ForkRecord {
  request: WorkspaceForkRequest;
  environment: ForkedEnvironmentRef;
  child: SandboxInstanceLike;
}

interface CleanupRecord {
  requestDigest: `sha256:${string}`;
  acknowledgement: WorkspaceCleanupAcknowledgement;
}

/** What the provider knows about one operation key before it acts on it. */
type Resolved<TRecord> =
  | { state: "known"; record: TRecord }
  | { state: "conflict"; existingRequestDigest: `sha256:${string}` }
  | { state: "undecided"; message: string }
  | { state: "absent" };

/** Checkpoint recovery adds a terminal state when its durable snapshot is gone. */
type ResolvedCheckpoint = Resolved<CheckpointRecord> | { state: "retired" };

const TANGLE_ATTESTATION_NONCE_PATTERN = /^(?:0x)?[0-9a-fA-F]{64}(?:[0-9a-fA-F]{64})?$/;

function confidentialForkRefusal(request: WorkspaceForkRequest): string | undefined {
  const confidential = request.confidential;
  if (confidential?.requested !== true) return undefined;
  if (
    confidential.nonce === undefined ||
    !TANGLE_ATTESTATION_NONCE_PATTERN.test(confidential.nonce)
  )
    return "Tangle confidential forks require a 32-64 byte hexadecimal attestation nonce";
  if (confidential.sealed === true)
    return "Tangle confidential forks cannot prove sealed no-persistence because the deployed job does not carry that requirement";
  return "Tangle confidential workspace forks are unavailable because the deployed job does not carry snapshot restore inputs";
}

export interface TangleWorkspaceBranchingOptions {
  box: SandboxInstanceLike;
  client: SandboxClientLike;
  provider: string;
  confidentialAttestationVerifier?: TangleConfidentialAttestationVerifier;
  requireNativeSessionCapture?: boolean;
}

/**
 * Carry the verifier only when the caller supplied one. Every option type that
 * accepts it is exact-optional, so an explicit `undefined` is not an absent key.
 */
export function confidentialVerifierOption(
  verifier: TangleConfidentialAttestationVerifier | undefined
): { confidentialAttestationVerifier?: TangleConfidentialAttestationVerifier } {
  return verifier === undefined
    ? {}
    : { confidentialAttestationVerifier: verifier };
}

/**
 * Build the exact workspace contract over the managed Sandbox operations.
 *
 * The adapter requires list and lookup surfaces in addition to create and
 * delete methods. Without recovery, it cannot safely claim durable branching.
 */
export function createTangleWorkspaceBranching(
  options: TangleWorkspaceBranchingOptions
): AgentWorkspaceBranching | undefined {
  const { box, client, provider } = options;
  boundedIdentifier(provider, "Tangle workspace branching provider");
  boundedIdentifier(box.id, "Tangle workspace branching environment id");
  if (!supportsWorkspaceBranching(box, client)) return undefined;

  const checkpoints = new Map<string, CheckpointRecord>();
  const forks = new Map<string, ForkRecord>();
  const cleanup = new Map<string, CleanupRecord>();

  /**
   * Answer what this provider already knows about one checkpoint key.
   *
   * The in-process record answers first; otherwise the Sandbox inventory and
   * operation ledger rebuild it after a restart. `absent` means the key has no
   * record, which is the only state where a caller may go on to create one.
   * `retired` means the durable operation settled but its snapshot is gone.
   */
  const resolveCheckpoint = async (
    request: Pick<
      WorkspaceCheckpointRequest,
      "idempotencyKey" | "requestDigest"
    >,
    signal?: AbortSignal
  ): Promise<ResolvedCheckpoint> => {
    const local = checkpoints.get(request.idempotencyKey);
    if (local) {
      return local.request.requestDigest === request.requestDigest
        ? { state: "known", record: local }
        : {
            state: "conflict",
            existingRequestDigest: local.request.requestDigest,
          };
    }
    const recovered = await reconcileCheckpoint(
      box,
      provider,
      request,
      signal
    );
    if (recovered.state === "undecided") {
      return {
        state: "undecided",
        message: undecidedCheckpointMessage(recovered),
      };
    }
    if (recovered.state === "found") {
      checkpoints.set(request.idempotencyKey, recovered.record);
      return { state: "known", record: recovered.record };
    }
    return recovered;
  };

  /** The fork equivalent of {@link resolveCheckpoint}. */
  const resolveLocalFork = (
    request: Pick<WorkspaceForkRequest, "idempotencyKey" | "requestDigest">
  ): Resolved<ForkRecord> => {
    const local = forks.get(request.idempotencyKey);
    if (!local) return { state: "absent" };
    return local.request.requestDigest === request.requestDigest
      ? { state: "known", record: local }
      : {
          state: "conflict",
          existingRequestDigest: local.request.requestDigest,
        };
  };

  const resolveFork = async (
    request: Pick<WorkspaceForkRequest, "idempotencyKey" | "requestDigest">,
    signal?: AbortSignal
  ): Promise<Resolved<ForkRecord>> => {
    const local = forks.get(request.idempotencyKey);
    if (local) {
      return local.request.requestDigest === request.requestDigest
        ? { state: "known", record: local }
        : {
            state: "conflict",
            existingRequestDigest: local.request.requestDigest,
          };
    }
    const recovered = await findForkByKey(
      client,
      box,
      provider,
      request.idempotencyKey,
      signal
    );
    if (recovered === undefined) {
      return {
        state: "undecided",
        message: "Sandbox child inventory is unavailable",
      };
    }
    if (!recovered) return { state: "absent" };
    if (recovered.marker.requestDigest !== request.requestDigest) {
      return {
        state: "conflict",
        existingRequestDigest: recovered.marker.requestDigest,
      };
    }
    const child = await completeForkChild(client, recovered.child, signal);
    if (!child) {
      return {
        state: "undecided",
        message: "Sandbox fork child identity is incomplete",
      };
    }
    const environment = await environmentFromChild(
      recovered.marker.request,
      child,
      provider,
      recovered.createdAt ?? child.createdAt,
      options.confidentialAttestationVerifier,
      signal
    );
    if (!environment) {
      return {
        state: "undecided",
        message: "Sandbox fork child identity is incomplete",
      };
    }
    const record = {
      request: recovered.marker.request,
      environment,
      child,
    };
    forks.set(request.idempotencyKey, record);
    return { state: "known", record };
  };

  const checkpoint = async (
    input: WorkspaceCheckpointRequest,
    operation?: { signal?: AbortSignal }
  ): Promise<WorkspaceCheckpointResult> => {
    const request = WorkspaceCheckpointRequestSchema.parse(input);
    assertCheckpointSource(request, provider, box.id);
    const known = await resolveCheckpoint(request, operation?.signal);
    if (known.state === "conflict") {
      return checkpointConflict(request, known.existingRequestDigest);
    }
    if (known.state === "undecided") {
      return checkpointUnknown(
        request,
        `${known.message}; retry after reconciliation`,
        true
      );
    }
    if (known.state === "retired") {
      return checkpointUnknown(
        request,
        "Sandbox checkpoint operation is settled but its snapshot is no longer present; the idempotency key cannot be reused",
        false
      );
    }
    if (known.state === "known") {
      return checkpointSuccess(request, known.record.checkpoint, "replayed");
    }

    const tags = checkpointMarkerTags(request);
    let result: SandboxSnapshotResultLike;
    try {
      operation?.signal?.throwIfAborted();
      result = await awaitWithSignal(
        box.snapshot?.({ tags, idempotencyKey: request.idempotencyKey }),
        operation?.signal
      );
    } catch (error) {
      operation?.signal?.throwIfAborted();
      const conflict = await checkpointConflictFromRemote(
        box,
        provider,
        request,
        operation?.signal
      );
      if (conflict) return conflict;
      // A host backup that failed may already be recorded as a failed exact
      // operation; prefer that evidence over a generic create error (#878).
      const recovered = await reconcileCheckpoint(
        box,
        provider,
        request,
        operation?.signal
      );
      if (recovered.state === "undecided" && recovered.reason === "operation_failed") {
        return checkpointUnknown(
          request,
          `${undecidedCheckpointMessage(recovered)}; create failed: ${safeError(error)}`,
          true
        );
      }
      return checkpointUnknown(
        request,
        `Sandbox checkpoint outcome is unresolved: ${safeError(error)}`,
        true
      );
    }
    if (!result || !validSnapshotResult(result)) {
      return checkpointUnknown(
        request,
        "Sandbox checkpoint returned no complete idempotent acknowledgement",
        true
      );
    }
    if (
      result.idempotency === undefined ||
      (result.idempotency.outcome !== "created" &&
        result.idempotency.outcome !== "replayed") ||
      safeString(result.idempotency.requestDigest) === undefined
    ) {
      return checkpointUnknown(
        request,
        "Sandbox checkpoint did not report idempotency state",
        true
      );
    }
    const resultMarker = checkpointMarkerFromTags(
      result.tags,
      request.idempotencyKey
    );
    if (resultMarker && resultMarker.requestDigest !== request.requestDigest) {
      return checkpointConflict(request, resultMarker.requestDigest);
    }
    if (
      resultMarker &&
      !checkpointMarkerBelongsToSource(resultMarker, provider, box.id)
    ) {
      return checkpointUnknown(
        request,
        "Sandbox checkpoint acknowledgement belongs to another source",
        false
      );
    }
    if (result.idempotency.outcome === "replayed") {
      const recovered = await reconcileCheckpoint(
        box,
        provider,
        request,
        operation?.signal
      );
      if (recovered.state === "retired" || recovered.state === "absent") {
        return checkpointUnknown(
          request,
          "Sandbox replay acknowledged a checkpoint that is no longer present",
          false
        );
      }
      if (recovered.state === "undecided") {
        return checkpointUnknown(
          request,
          recovered.reason === "operation_failed"
            ? undecidedCheckpointMessage(recovered)
            : recovered.reason === "metadata_invalid"
              ? "Sandbox replay returned invalid checkpoint metadata"
              : "Sandbox replay could not be reconciled with live checkpoint inventory",
          true
        );
      }
      if (recovered.state === "conflict") {
        return checkpointConflict(request, recovered.existingRequestDigest);
      }
      checkpoints.set(request.idempotencyKey, recovered.record);
      return checkpointSuccess(
        request,
        recovered.record.checkpoint,
        "replayed"
      );
    }
    if (!resultMarker) {
      return checkpointUnknown(
        request,
        "Sandbox checkpoint acknowledgement omitted its provider recovery marker",
        true
      );
    }
    const record = checkpointRecordFromSnapshot(request, result);
    if (!record) {
      return checkpointUnknown(
        request,
        "Sandbox checkpoint acknowledgement contains invalid metadata",
        true
      );
    }
    checkpoints.set(request.idempotencyKey, record);
    return checkpointSuccess(
      request,
      record.checkpoint,
      result.idempotency.outcome
    );
  };

  const lookupCheckpoint = async (
    input: WorkspaceOperationLookupRequest,
    operation?: { signal?: AbortSignal }
  ): Promise<WorkspaceCheckpointLookupResult> => {
    const request = WorkspaceOperationLookupRequestSchema.parse(input);
    const known = await resolveCheckpoint(request, operation?.signal);
    if (known.state === "conflict") {
      return checkpointLookupConflict(request, known.existingRequestDigest);
    }
    if (known.state === "undecided") {
      return checkpointLookupUnknown(request, known.message, true);
    }
    if (known.state === "retired") {
      return checkpointNotFound(request);
    }
    if (known.state === "known") {
      return checkpointFound(request, known.record.checkpoint);
    }
    return checkpointNotFound(request);
  };

  const deleteCheckpoint: AgentWorkspaceBranching["deleteCheckpoint"] = async (input, operation) => {
    const request = WorkspaceCleanupRequestSchema.parse(input);
    if (request.kind !== "checkpoint") {
      throw new Error("Tangle checkpoint cleanup received a fork request");
    }
    assertCleanupProvider(request, provider);
    const previous = cleanup.get(request.operationId);
    if (previous) {
      if (previous.requestDigest !== request.requestDigest) {
        return cleanupConflict(request, previous.requestDigest);
      }
      return previous.acknowledgement.status === "deleted"
        ? cleanupAlreadyAbsent(request)
        : previous.acknowledgement;
    }

    // A child created from a checkpoint holds a full restore of it in its own
    // volume, and Sandbox deletes a snapshot without regard to children, so
    // deletion reads only this source's snapshots. One Sandbox path still names
    // the checkpoint after create: last-resort sidecar recreation replays the
    // child's original create request, and after deletion that replay fails
    // with SNAPSHOT_NOT_FOUND instead of restoring the checkpoint
    // (agent-container#9388). The
    // account-wide child scan this replaces paged a listing that Sandbox
    // rebuilds and re-sorts on every page; on a busy account a page failed or
    // repeated, deletion was never attempted, and the source was kept running.
    const known = await findManagedCheckpoint(
      box,
      provider,
      request.targetId,
      undefined,
      operation?.signal
    );
    if (known.state === "unknown") {
      return cleanupUnknown(
        request,
        `Sandbox checkpoint lookup answered unknown (${known.reason}); deletion was not attempted`,
        true
      );
    }
    if (known.state === "absent") {
      const acknowledgement = cleanupAlreadyAbsent(request);
      cleanup.set(request.operationId, {
        requestDigest: request.requestDigest,
        acknowledgement,
      });
      return acknowledgement;
    }

    let result: SandboxSnapshotDeleteAcknowledgementLike;
    try {
      result = await deleteSandboxCheckpointSnapshot(box, known.snapshotId, operation);
    } catch (error) {
      operation?.signal?.throwIfAborted();
      return checkpointDeleteRefusal(request, error, operation?.onRetained);
    }
    const outcome = snapshotDeleteOutcome(result, known.snapshotId);
    if (outcome !== "deleted" && outcome !== "already_absent") {
      return cleanupUnknown(
        request,
        "Sandbox delete answered unknown (deletion not attested)",
        true
      );
    }
    const acknowledgement =
      outcome === "deleted"
        ? cleanupDeleted(request)
        : cleanupAlreadyAbsent(request);
    forgetRecords(
      checkpoints,
      (record) => record.snapshotId === request.targetId
    );
    cleanup.set(request.operationId, {
      requestDigest: request.requestDigest,
      acknowledgement,
    });
    return acknowledgement;
  };

  const fork = async (
    input: WorkspaceForkRequest,
    operation?: { signal?: AbortSignal }
  ): Promise<WorkspaceForkResult> => {
    const request = WorkspaceForkRequestSchema.parse(input);
    assertForkSource(request, provider, box.id);
    if (
      request.confidential?.requested === true &&
      (typeof options.confidentialAttestationVerifier !== "function" ||
        typeof box.getTeeAttestation !== "function")
    ) {
      return forkUnknown(
        request,
        "Confidential fork requires a trusted verifier and Sandbox attestation support",
        false
      );
    }
    // A key this handle has not recorded is created again with the same key: Sandbox applies the
    // key and replays the child it already created for it. Searching the account for the key's
    // child first paged every sandbox in the account, which timed out or repeated rows on an
    // account with thousands of them, so a fork answered unknown (agent-sdk#439 removed the same
    // scan from deleteCheckpoint). This provider cannot create a confidential fork, only recover
    // one, so that request still searches; lookupFork does too, for a key it must recover.
    const known =
      request.confidential?.requested === true
        ? await resolveFork(request, operation?.signal)
        : resolveLocalFork(request);
    if (known.state === "conflict") {
      return forkConflict(request, known.existingRequestDigest);
    }
    if (known.state === "undecided") {
      return forkUnknown(
        request,
        `${known.message}; retry after reconciliation`,
        true
      );
    }
    if (known.state === "known") {
      return forkSuccess(request, known.record.environment, "replayed");
    }

    const confidentialRefusal = confidentialForkRefusal(request);
    if (confidentialRefusal !== undefined) {
      return forkUnknown(request, confidentialRefusal, false);
    }

    const checkpoint = [...checkpoints.values()].some(
      (record) =>
        canonicalCandidateDigest(record.checkpoint) ===
        canonicalCandidateDigest(request.checkpoint)
    )
      ? undefined
      : await inspectCheckpointResource(box, provider, request.checkpoint, operation?.signal);
    if (checkpoint !== undefined && checkpoint.state !== "found") {
      return forkUnknown(
        request,
        checkpoint.state === "absent"
          ? "Requested checkpoint is absent"
          : `Sandbox checkpoint lookup answered unknown (${checkpoint.reason})`,
        true
      );
    }

    // A fork creates another proxy. Copying either the files or the parent's
    // terms cannot give the child a share of the parent's remaining allowance.
    const needsGrant = () => forkUnknown(
      request,
      "A budgeted workspace needs a separate model send authorization for its child",
      false
    );
    if (
      Object.hasOwn(box.metadata ?? {}, MODEL_SEND_BUDGET_METADATA_KEY) ||
      Object.hasOwn(request.metadata ?? {}, MODEL_SEND_BUDGET_METADATA_KEY)
    ) return needsGrant();
    if (box.modelSendBudget) {
      try {
        await awaitWithSignal(box.modelSendBudget.get(), operation?.signal);
        return needsGrant();
      } catch (error) {
        operation?.signal?.throwIfAborted();
        // A missing sandbox is also a 404. Only explicit absence allows create.
        const miss = error as { status?: unknown; code?: unknown } | null;
        if (miss?.status !== 404 || miss.code !== "NO_MODEL_SEND_BUDGET") {
          return forkUnknown(request, "Cannot establish the source model send budget", true);
        }
      }
    }

    const metadata = forkMarkerMetadata(request);
    let returnedChild: SandboxInstanceLike;
    let outcome: "created" | "replayed";
    try {
      // Sandbox fork copies live VM memory, not the durable workspace view.
      // Restore the checkpoint so files written before the checkpoint survive.
      returnedChild = await awaitWithSignal(
        client.create(
          {
            fromSnapshot: request.checkpoint.checkpointId,
            fromSandboxId: box.id,
            idempotencyKey: request.idempotencyKey,
            metadata,
            ...(options.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
            ...(request.name === undefined ? {} : { name: request.name }),
          },
          operation?.signal === undefined
            ? undefined
            : { signal: operation.signal }
        ),
        operation?.signal
      );
      const receipt = returnedChild.createReceipt?.();
      if (
        !receipt ||
        receipt.idempotencyKeyApplied !== true ||
        (receipt.outcome !== "created" &&
          receipt.outcome !== "idempotent_replay")
      ) {
        const compensation = await compensateCreatedForkChild(
          returnedChild,
          receipt?.outcome === "created" ? "created" : "replayed",
          operation?.signal
        );
        const removed =
          compensation === "destroyed" || compensation === "already_absent";
        return forkUnknown(
          request,
          removed
            ? "Sandbox snapshot restore returned no complete create receipt; the newly created child was removed"
            : "Sandbox snapshot restore returned no complete create receipt; child cleanup was not confirmed",
          !removed
        );
      }
      outcome =
        receipt.outcome === "idempotent_replay" ? "replayed" : "created";
      if (options.requireNativeSessionCapture) {
        try {
          requireNativeCaptureProof(returnedChild, true);
        } catch (error) {
          const compensation = await compensateCreatedForkChild(returnedChild, outcome, operation?.signal);
          const removed = compensation === "destroyed" || compensation === "already_absent";
          return forkUnknown(request, `Sandbox snapshot restore capture proof failed: ${safeError(error)}; cleanup ${compensation}`, !removed);
        }
      }
    } catch (error) {
      operation?.signal?.throwIfAborted();
      const conflict = await forkConflictFromRemote(
        client,
        box,
        provider,
        request,
        options.confidentialAttestationVerifier,
        operation?.signal
      );
      return (
        conflict ??
        forkUnknown(
          request,
          `Sandbox snapshot restore outcome is unresolved: ${safeError(error)}`,
          true
        )
      );
    }
    if (
      !returnedChild ||
      typeof returnedChild !== "object" ||
      safeIdentifier(returnedChild.id) === undefined ||
      returnedChild.id === box.id
    ) {
      const compensation = returnedChild
        ? await compensateCreatedForkChild(
            returnedChild,
            outcome,
            operation?.signal
          )
        : "not_attempted";
      const removed =
        compensation === "destroyed" || compensation === "already_absent";
      return forkUnknown(
        request,
        removed
          ? "Sandbox snapshot restore returned an invalid child; the newly created child was removed"
          : "Sandbox snapshot restore returned an invalid child; child cleanup was not confirmed",
        !removed
      );
    }
    const child = await completeForkChild(
      client,
      returnedChild,
      operation?.signal
    );
    if (!child) {
      const compensation = await compensateCreatedForkChild(
        returnedChild,
        outcome,
        operation?.signal
      );
      const removed =
        compensation === "destroyed" || compensation === "already_absent";
      return forkUnknown(
        request,
        removed
          ? "Sandbox snapshot restore returned a child without a complete identity; the newly created child was removed"
          : "Sandbox snapshot restore returned a child without a complete identity; child cleanup was not confirmed",
        !removed
      );
    }
    const childMarker = forkMarkerFromMetadata(child.metadata);
    if (childMarker) {
      if (!markerBelongsToSource(childMarker, provider, box.id)) {
        return forkUnknown(
          request,
          "Sandbox snapshot restore returned a child marked for another source",
          true
        );
      }
      if (
        childMarker.idempotencyKey !== request.idempotencyKey ||
        childMarker.requestDigest !== request.requestDigest
      ) {
        return forkConflict(request, childMarker.requestDigest);
      }
    }
    if (!childMarker) {
      const compensation = await compensateCreatedForkChild(
        returnedChild,
        outcome,
        operation?.signal
      );
      const removed =
        compensation === "destroyed" || compensation === "already_absent";
      return forkUnknown(
        request,
        removed
          ? "Sandbox snapshot restore acknowledgement omitted its provider recovery marker; the newly created child was removed"
          : "Sandbox snapshot restore acknowledgement omitted its provider recovery marker; child cleanup was not confirmed",
        !removed
      );
    }
    const environment = await environmentFromChild(
      request,
      child,
      provider,
      child.createdAt,
      options.confidentialAttestationVerifier,
      operation?.signal
    );
    if (!environment) {
      return forkUnknown(
        request,
        "Sandbox snapshot restore returned a child without a valid identity",
        true
      );
    }
    const record = { request, environment, child };
    forks.set(request.idempotencyKey, record);
    return forkSuccess(request, environment, outcome);
  };

  const lookupFork = async (
    input: WorkspaceOperationLookupRequest,
    operation?: { signal?: AbortSignal }
  ): Promise<WorkspaceForkLookupResult> => {
    const request = WorkspaceOperationLookupRequestSchema.parse(input);
    const known = await resolveFork(request, operation?.signal);
    if (known.state === "conflict") {
      return forkLookupConflict(request, known.existingRequestDigest);
    }
    if (known.state === "undecided") {
      return forkLookupUnknown(request, known.message, true);
    }
    if (known.state === "known") {
      return forkFound(request, known.record.environment);
    }

    try {
      const lookup = await awaitWithSignal(
        box.getForkOperation?.(request.idempotencyKey, {
          count: 1,
          metadata: {},
        }),
        operation?.signal
      );
      const settled = lookupOutcomeFromSandbox(lookup, "fork");
      return settled.absent
        ? forkNotFound(request)
        : forkLookupUnknown(request, settled.message, settled.retryable);
    } catch (error) {
      operation?.signal?.throwIfAborted();
      return forkLookupUnknown(
        request,
        `Sandbox fork lookup failed: ${safeError(error)}`,
        true
      );
    }
  };

  const destroyFork = async (
    input: WorkspaceCleanupRequest & { kind: "fork" },
    operation?: { signal?: AbortSignal }
  ): Promise<WorkspaceCleanupAcknowledgement> => {
    const request = WorkspaceCleanupRequestSchema.parse(input);
    if (request.kind !== "fork") {
      throw new Error("Tangle fork cleanup received a checkpoint request");
    }
    assertCleanupProvider(request, provider);
    const previous = cleanup.get(request.operationId);
    if (previous) {
      if (previous.requestDigest !== request.requestDigest) {
        return cleanupConflict(request, previous.requestDigest);
      }
      if (previous.acknowledgement.status === "deleted") {
        return cleanupAlreadyAbsent(request);
      }
      return previous.acknowledgement;
    }

    const localFork = [...forks.values()].find(
      (record) => record.environment.environmentId === request.targetId
    );
    const child =
      localFork?.child ??
      (await findForkChildById(
        client,
        box,
        provider,
        request.targetId,
        operation?.signal
      ));
    if (child === undefined) {
      return cleanupUnknown(
        request,
        "Sandbox child inventory is unavailable; destruction was not attempted",
        true
      );
    }
    if (child === null) {
      const acknowledgement = cleanupAlreadyAbsent(request);
      cleanup.set(request.operationId, {
        requestDigest: request.requestDigest,
        acknowledgement,
      });
      return acknowledgement;
    }

    let result: SandboxDeleteAcknowledgementLike;
    try {
      result = await settledDelete(child, operation?.signal);
    } catch (error) {
      operation?.signal?.throwIfAborted();
      return cleanupTransportFailure(
        request,
        `Sandbox fork destruction failed: ${safeError(error)}`,
        true
      );
    }
    const outcome =
      result &&
      result.sandboxId === request.targetId &&
      (result.outcome === "destroyed" || result.outcome === "already_absent")
        ? result.outcome
        : "unknown";
    if (outcome !== "destroyed" && outcome !== "already_absent") {
      return cleanupUnknown(
        request,
        "Sandbox did not attest fork destruction",
        true
      );
    }
    const acknowledgement =
      outcome === "destroyed"
        ? cleanupDeleted(request)
        : cleanupAlreadyAbsent(request);
    forgetRecords(
      forks,
      (record) => record.environment.environmentId === request.targetId
    );
    cleanup.set(request.operationId, {
      requestDigest: request.requestDigest,
      acknowledgement,
    });
    return acknowledgement;
  };

  const retryKeptSourceCleanup: NonNullable<
    AgentWorkspaceBranching["retryKeptSourceCleanup"]
  > = async (input, operation) => {
    const checkpoints = input.checkpoints ?? [];
    if (checkpoints.length === 0) {
      throw new Error("Tangle retryKeptSourceCleanup requires at least one checkpoint cleanup");
    }
    const results: WorkspaceKeptSourceCleanupResult["checkpoints"] = [];
    for (const request of checkpoints) {
      operation?.signal?.throwIfAborted();
      const acknowledgement = await deleteCheckpoint(request, { signal: operation?.signal });
      results.push({ request, acknowledgement });
      if (acknowledgement.status !== "deleted" && acknowledgement.status !== "already_absent") {
        return {
          sourceEnvironmentId: box.id,
          checkpoints: results,
          source: {
            status: "kept",
            unknownStep: `checkpoint:${request.targetId}`,
            message:
              acknowledgement.message ??
              `Checkpoint cleanup answered ${acknowledgement.status}; source was not destroyed`,
          },
        };
      }
    }
    if (typeof box.delete !== "function") {
      return {
        sourceEnvironmentId: box.id,
        checkpoints: results,
        source: {
          status: "kept",
          unknownStep: "source:destroy",
          message: "Sandbox source destroy is unavailable; source was not destroyed",
        },
      };
    }
    let result: SandboxDeleteAcknowledgementLike;
    try {
      result = await settledDelete(box, operation?.signal);
    } catch (error) {
      operation?.signal?.throwIfAborted();
      return {
        sourceEnvironmentId: box.id,
        checkpoints: results,
        source: {
          status: "kept",
          unknownStep: "source:destroy",
          message: `Sandbox source destroy failed: ${safeError(error)}`,
        },
      };
    }
    const outcome =
      result &&
      result.sandboxId === box.id &&
      (result.outcome === "destroyed" || result.outcome === "already_absent")
        ? result.outcome
        : "unknown";
    if (outcome === "unknown") {
      return {
        sourceEnvironmentId: box.id,
        checkpoints: results,
        source: {
          status: "kept",
          unknownStep: "source:destroy",
          message: "Sandbox did not attest source destruction",
        },
      };
    }
    return {
      sourceEnvironmentId: box.id,
      checkpoints: results,
      source: { status: outcome },
    };
  };

  return {
    checkpoint,
    lookupCheckpoint,
    inspectCheckpoint: async (reference, operation) =>
      (await inspectCheckpointResource(box, provider, reference, operation?.signal)).state,
    deleteCheckpoint,
    retryKeptSourceCleanup,
    fork,
    lookupFork,
    destroyFork,
  };
}

/** Capability support requires every operation used by recovery and cleanup. */
export function supportsWorkspaceBranching(
  box: SandboxInstanceLike,
  client: SandboxClientLike
): boolean {
  return (
    typeof client.create === "function" &&
    typeof client.list === "function" &&
    typeof client.get === "function" &&
    typeof box.snapshot === "function" &&
    typeof box.listSnapshots === "function" &&
    typeof box.deleteSnapshot === "function" &&
    typeof box.getSnapshotOperation === "function"
  );
}

/** Drop every in-process record for a resource the platform no longer holds. */
function forgetRecords<T>(
  records: Map<string, T>,
  matches: (record: T) => boolean
): void {
  for (const [key, record] of records) {
    if (matches(record)) records.delete(key);
  }
}

function assertCheckpointSource(
  request: WorkspaceCheckpointRequest,
  provider: string,
  environmentId: string
): void {
  if (
    request.source.provider !== provider ||
    request.source.environmentId !== environmentId
  ) {
    throw new Error(
      "Tangle checkpoint source does not belong to this environment"
    );
  }
}

function assertForkSource(
  request: WorkspaceForkRequest,
  provider: string,
  environmentId: string
): void {
  if (
    request.checkpoint.provider !== provider ||
    request.checkpoint.source.provider !== provider ||
    request.checkpoint.source.environmentId !== environmentId
  ) {
    throw new Error(
      "Tangle fork checkpoint does not belong to this environment"
    );
  }
}

function assertCleanupProvider(
  request: WorkspaceCleanupRequest,
  provider: string
): void {
  if (request.provider !== provider) {
    throw new Error("Tangle cleanup provider does not match this provider");
  }
}

async function environmentFromChild(
  request: WorkspaceForkRequest,
  child: SandboxInstanceLike,
  provider: string,
  createdAt: Date | string | undefined,
  verifier: TangleConfidentialAttestationVerifier | undefined,
  signal?: AbortSignal
): Promise<ForkedEnvironmentRef | undefined> {
  signal?.throwIfAborted();
  const environmentId = safeIdentifier(child.id);
  if (
    !environmentId ||
    environmentId === request.checkpoint.source.environmentId
  ) {
    return undefined;
  }
  if (createdAt === undefined) return undefined;
  let normalizedCreatedAt: string;
  try {
    normalizedCreatedAt = isoDate(createdAt);
  } catch {
    return undefined;
  }
  let metadata: Record<string, unknown> | undefined;
  try {
    metadata =
      request.metadata === undefined ? undefined : cloneJson(request.metadata, "Tangle branch request metadata");
  } catch {
    return undefined;
  }
  let attestation: ConfidentialAttestation | undefined;
  if (
    request.confidential?.requested === true &&
    typeof verifier === "function"
  ) {
    attestation = await confidentialAttestationForChild(
      request,
      child,
      provider,
      verifier,
      signal
    );
  }
  const environment = ForkedEnvironmentRefSchema.safeParse({
    provider,
    environmentId,
    sourceEnvironmentId: request.checkpoint.source.environmentId,
    source: request.checkpoint.source,
    sourceCheckpointId: request.checkpoint.checkpointId,
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    createdAt: normalizedCreatedAt,
    placement: request.placement,
    confidentialRequested: request.confidential?.requested === true,
    ...(attestation === undefined
      ? {}
      : { confidentialAttestation: attestation }),
    ...(attestation === undefined ? {} : { confidential: true }),
    ...(metadata === undefined ? {} : { metadata }),
  });
  signal?.throwIfAborted();
  return environment.success ? environment.data : undefined;
}

async function confidentialAttestationForChild(
  request: WorkspaceForkRequest,
  child: SandboxInstanceLike,
  provider: string,
  verifier: TangleConfidentialAttestationVerifier,
  signal?: AbortSignal
): Promise<ConfidentialAttestation | undefined> {
  const confidential = ConfidentialExecutionRequestSchema.parse(
    request.confidential
  );
  if (
    !confidential.requested ||
    typeof child.getTeeAttestation !== "function"
  ) {
    return undefined;
  }
  let response: SandboxTeeAttestationResponseLike;
  try {
    response = await awaitWithSignal(
      child.getTeeAttestation({ attestationNonce: confidential.nonce }),
      signal
    );
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
  if (
    !response ||
    response.sandbox_id !== child.id ||
    !response.attestation ||
    safeIdentifier(response.attestationNonce) === undefined ||
    response.attestationNonce !== confidential.nonce
  ) {
    return undefined;
  }
  // The canonical codec validates the complete report before its bytes are used.
  const quote = encodeTangleConfidentialAttestationQuote(response.attestation);
  if (quote === undefined) return undefined;
  const measurement = sha256Bytes(
    Uint8Array.from(response.attestation.measurement)
  );
  let verifiedAt: string;
  try {
    verifiedAt = new Date(response.attestation.timestamp * 1_000).toISOString();
  } catch {
    return undefined;
  }
  const expected: ConfidentialExecutionEnvironment = {
    provider,
    environmentId: child.id,
    source: request.checkpoint.source,
    requestDigest: request.requestDigest,
    confidentialRequested: true,
  };
  const material = {
    provider,
    requested: true as const,
    tee: response.attestation.tee_type,
    nonce: confidential.nonce,
    measurement,
    environmentId: child.id,
    source: request.checkpoint.source,
    requestDigest: request.requestDigest,
    profileDigest: confidential.profileDigest,
    policy: confidential.policy,
    quote,
    verifiedAt,
  };
  let verification;
  try {
    const provisional = {
      ...material,
      providerKeyId: "unverified",
      providerSignature: "unverified",
    };
    const provisionalResult =
      ConfidentialAttestationSchema.safeParse(provisional);
    if (!provisionalResult.success) return undefined;
    verification = await verifier({
      report: response.attestation,
      expected,
      attestation: provisionalResult.data,
    });
  } catch {
    return undefined;
  }
  if (
    verification === null ||
    !verification ||
    !safeIdentifier(verification.providerKeyId) ||
    !safeString(verification.providerSignature) ||
    verification.providerSignature === quote ||
    (verification.measurement !== undefined &&
      verification.measurement !== measurement)
  ) {
    return undefined;
  }
  const attestation = ConfidentialAttestationSchema.safeParse({
    ...material,
    providerKeyId: verification.providerKeyId,
    providerSignature: verification.providerSignature,
  });
  if (!attestation.success) return undefined;
  // Run the canonical binding checks as a final local fail-closed assertion.
  return confidentialExecutionVerified({
    request: confidential,
    environment: expected,
    attestation: attestation.data,
    verifyProviderAttestation: () => true,
  })
    ? attestation.data
    : undefined;
}


/**
 * Delete a sandbox and answer how that ended. Sandbox can answer `accepted`
 * while the sandbox is still being deleted; its operation says when it is gone.
 */
async function settledDelete(
  box: SandboxInstanceLike,
  signal?: AbortSignal
): Promise<SandboxDeleteAcknowledgementLike> {
  const answer = (await awaitWithSignal(
    box.delete?.(),
    signal
  )) as SandboxDeleteAcknowledgementLike;
  if (answer?.outcome !== "accepted" || !answer.operation) return answer;
  const { result } = await awaitWithSignal(
    answer.operation.wait(signal ? { signal } : {}),
    signal
  );
  return {
    sandboxId: answer.sandboxId,
    outcome: result?.deleted === true ? "destroyed" : "unknown",
  };
}

type ForkCompensation =
  | "destroyed"
  | "already_absent"
  | "unconfirmed"
  | "not_attempted";

/** Remove only a child this exact create call confirmed it created. */
async function compensateCreatedForkChild(
  child: SandboxInstanceLike,
  outcome: "created" | "replayed",
  signal?: AbortSignal
): Promise<ForkCompensation> {
  if (outcome !== "created") return "not_attempted";
  if (typeof child.delete !== "function") return "unconfirmed";
  try {
    const acknowledgement = await settledDelete(child, signal);
    if (
      acknowledgement?.sandboxId !== child.id ||
      (acknowledgement.outcome !== "destroyed" &&
        acknowledgement.outcome !== "already_absent")
    ) {
      return "unconfirmed";
    }
    return acknowledgement.outcome;
  } catch {
    signal?.throwIfAborted();
    return "unconfirmed";
  }
}

/**
 * Turn a failed create into a conflict only from provider-owned material.
 *
 * The Sandbox operation ledger also reports a conflicting digest, but that
 * digest covers the Sandbox request body, not this interface's identity, so it
 * is never presented as an interface digest.
 */
async function checkpointConflictFromRemote(
  box: SandboxInstanceLike,
  provider: string,
  request: WorkspaceCheckpointRequest,
  signal?: AbortSignal
): Promise<WorkspaceCheckpointResult | undefined> {
  signal?.throwIfAborted();
  const recovered = await reconcileCheckpoint(
    box,
    provider,
    request,
    signal
  );
  signal?.throwIfAborted();
  if (recovered.state === "retired") {
    return checkpointUnknown(
      request,
      "Sandbox checkpoint operation is settled but its snapshot is no longer present; the idempotency key cannot be reused",
      false
    );
  }
  if (recovered.state === "conflict") {
    return checkpointConflict(request, recovered.existingRequestDigest);
  }
  return recovered.state !== "found"
    ? undefined
    : checkpointSuccess(request, recovered.record.checkpoint, "replayed");
}

/** The fork equivalent of {@link checkpointConflictFromRemote}. */
async function forkConflictFromRemote(
  client: SandboxClientLike,
  box: SandboxInstanceLike,
  provider: string,
  request: WorkspaceForkRequest,
  verifier: TangleConfidentialAttestationVerifier | undefined,
  signal?: AbortSignal
): Promise<WorkspaceForkResult | undefined> {
  const recovered = await findForkByKey(
    client,
    box,
    provider,
    request.idempotencyKey,
    signal
  );
  if (!recovered) return undefined;
  if (recovered.marker.requestDigest !== request.requestDigest) {
    return forkConflict(request, recovered.marker.requestDigest);
  }
  const child = await completeForkChild(client, recovered.child, signal);
  if (!child) return undefined;
  const environment = await environmentFromChild(
    recovered.marker.request,
    child,
    provider,
    recovered.createdAt ?? child.createdAt,
    verifier,
    signal
  );
  return environment === undefined
    ? undefined
    : forkSuccess(request, environment, "replayed");
}

function checkpointSuccess(
  request: WorkspaceCheckpointRequest,
  checkpoint: WorkspaceCheckpointRef,
  status: "created" | "replayed"
): WorkspaceCheckpointResult {
  return WorkspaceCheckpointResultSchema.parse({
    status,
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    checkpoint,
  });
}

function checkpointConflict(
  request: WorkspaceCheckpointRequest,
  existingRequestDigest: string
): WorkspaceCheckpointResult {
  return WorkspaceCheckpointResultSchema.parse({
    status: "conflict",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    existingRequestDigest,
  });
}

function checkpointUnknown(
  request: WorkspaceCheckpointRequest,
  message: string,
  retryable: boolean
): WorkspaceCheckpointResult {
  return WorkspaceCheckpointResultSchema.parse({
    status: "unknown",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    message: boundedString(message, "Tangle checkpoint error"),
    retryable,
  });
}

function checkpointFound(
  request: WorkspaceOperationLookupRequest,
  checkpoint: WorkspaceCheckpointRef
): WorkspaceCheckpointLookupResult {
  return WorkspaceCheckpointLookupResultSchema.parse({
    status: "found",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    checkpoint,
  });
}

function checkpointNotFound(
  request: WorkspaceOperationLookupRequest
): WorkspaceCheckpointLookupResult {
  return WorkspaceCheckpointLookupResultSchema.parse({
    status: "not_found",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
  });
}

function checkpointLookupConflict(
  request: WorkspaceOperationLookupRequest,
  existingRequestDigest: string
): WorkspaceCheckpointLookupResult {
  return WorkspaceCheckpointLookupResultSchema.parse({
    status: "conflict",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    existingRequestDigest,
  });
}

function checkpointLookupUnknown(
  request: WorkspaceOperationLookupRequest,
  message: string,
  retryable: boolean
): WorkspaceCheckpointLookupResult {
  return WorkspaceCheckpointLookupResultSchema.parse({
    status: "unknown",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    message: boundedString(message, "Tangle checkpoint lookup error"),
    retryable,
  });
}

function forkSuccess(
  request: WorkspaceForkRequest,
  environment: ForkedEnvironmentRef,
  status: "created" | "replayed"
): WorkspaceForkResult {
  return WorkspaceForkResultSchema.parse({
    status,
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    environment,
  });
}

function forkConflict(
  request: WorkspaceForkRequest,
  existingRequestDigest: string
): WorkspaceForkResult {
  return WorkspaceForkResultSchema.parse({
    status: "conflict",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    existingRequestDigest,
  });
}

function forkUnknown(
  request: WorkspaceForkRequest,
  message: string,
  retryable: boolean
): WorkspaceForkResult {
  return WorkspaceForkResultSchema.parse({
    status: "unknown",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    message: boundedString(message, "Tangle fork error"),
    retryable,
  });
}

function forkFound(
  request: WorkspaceOperationLookupRequest,
  environment: ForkedEnvironmentRef
): WorkspaceForkLookupResult {
  return WorkspaceForkLookupResultSchema.parse({
    status: "found",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    environment,
  });
}

function forkNotFound(
  request: WorkspaceOperationLookupRequest
): WorkspaceForkLookupResult {
  return WorkspaceForkLookupResultSchema.parse({
    status: "not_found",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
  });
}

function forkLookupConflict(
  request: WorkspaceOperationLookupRequest,
  existingRequestDigest: string
): WorkspaceForkLookupResult {
  return WorkspaceForkLookupResultSchema.parse({
    status: "conflict",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    existingRequestDigest,
  });
}

function forkLookupUnknown(
  request: WorkspaceOperationLookupRequest,
  message: string,
  retryable: boolean
): WorkspaceForkLookupResult {
  return WorkspaceForkLookupResultSchema.parse({
    status: "unknown",
    idempotencyKey: request.idempotencyKey,
    requestDigest: request.requestDigest,
    message: boundedString(message, "Tangle fork lookup error"),
    retryable,
  });
}

/**
 * What a Sandbox snapshot delete of a snapshot this handle just listed did. Sandbox answers 200 for
 * "deleted, or already absent" and says which only when its controller can attest it; an explicit
 * `unknown` declines to say which and never means the snapshot remains, since the controller
 * tombstones it and refuses every later restore. The listing is the witness the controller lacked,
 * so the delete removed it. Read as `unknown` on real-work-benchmark-20261129b, such a delete left
 * Runtime naming the removed checkpoint as its restore point, and a reopen's create from it was
 * refused "Snapshot not found". A body that names no outcome stays unknown.
 */
function snapshotDeleteOutcome(
  result: SandboxSnapshotDeleteAcknowledgementLike | undefined,
  snapshotId: string
): "deleted" | "already_absent" | "unknown" {
  if (!result || result.snapshotId !== snapshotId) return "unknown";
  if (result.outcome === "deleted" || result.outcome === "already_absent")
    return result.outcome;
  return result.response?.attestation?.outcome === "unknown" ? "deleted" : "unknown";
}

/** Typed Sandbox retention holds the cleanup opt-in must surface without retrying. */
const RETAINED_HOLD_REASONS = new Set([
  "resume_generation_unconfirmed",
  "snapshot_delete_in_flight",
]);


type CheckpointDeleteOperation = { signal?: AbortSignal; onRetained?: "return" };

/** Forward onRetained so Sandbox ends every typed retention hold on first answer. */
async function deleteSandboxCheckpointSnapshot(
  box: {
    deleteSnapshot?: (
      snapshotId: string,
      operation?: CheckpointDeleteOperation,
    ) => Promise<SandboxSnapshotDeleteAcknowledgementLike>;
  },
  snapshotId: string,
  operation: CheckpointDeleteOperation | undefined,
): Promise<SandboxSnapshotDeleteAcknowledgementLike> {
  return awaitWithSignal(
    box.deleteSnapshot?.(snapshotId, {
      signal: operation?.signal,
      onRetained: operation?.onRetained,
    }),
    operation?.signal,
  );
}

/** An opted-in refusal applies to this attempt; a later call observes the provider again. */
function checkpointDeleteRefusal(
  request: WorkspaceCleanupRequest,
  error: unknown,
  onRetained: "return" | undefined,
): WorkspaceCleanupAcknowledgement {
  // An injected Sandbox client may have its own copy of the SDK's error class.
  const details = typeof error === "object" && error !== null
    ? error as Record<string, unknown>
    : undefined;
  const reason = details?.reason;
  if (
    onRetained === "return" && details?.status === 409 &&
    details.code === "RESUME_SNAPSHOT_RETAINED" &&
    typeof reason === "string" &&
    RETAINED_HOLD_REASONS.has(reason)
  ) {
    const message = typeof details.message === "string"
      ? details.message.slice(0, MAX_STRING_LENGTH)
      : undefined;
    return WorkspaceCleanupAcknowledgementSchema.parse({
      ...request,
      status: "retained",
      reason,
      providerCode: details.code,
      httpStatus: details.status,
      message: message || "Sandbox retained the checkpoint",
    });
  }
  return cleanupTransportFailure(request, `Sandbox checkpoint deletion failed: ${safeError(error)}`, true);
}

function cleanupDeleted(
  request: WorkspaceCleanupRequest
): WorkspaceCleanupAcknowledgement {
  return WorkspaceCleanupAcknowledgementSchema.parse({
    ...request,
    status: "deleted",
  });
}

function cleanupAlreadyAbsent(
  request: WorkspaceCleanupRequest
): WorkspaceCleanupAcknowledgement {
  return WorkspaceCleanupAcknowledgementSchema.parse({
    ...request,
    status: "already_absent",
  });
}

function cleanupConflict(
  request: WorkspaceCleanupRequest,
  existingRequestDigest: string
): WorkspaceCleanupAcknowledgement {
  return WorkspaceCleanupAcknowledgementSchema.parse({
    ...request,
    status: "conflict",
    existingRequestDigest,
    message: "Cleanup operation id is bound to another target",
  });
}

function cleanupUnknown(
  request: WorkspaceCleanupRequest,
  message: string,
  retryable: boolean
): WorkspaceCleanupAcknowledgement {
  return WorkspaceCleanupAcknowledgementSchema.parse({
    ...request,
    status: "unknown",
    message: boundedString(message, "Tangle cleanup error"),
    retryable,
  });
}

function cleanupTransportFailure(
  request: WorkspaceCleanupRequest,
  message: string,
  retryable: boolean
): WorkspaceCleanupAcknowledgement {
  return WorkspaceCleanupAcknowledgementSchema.parse({
    ...request,
    status: "transport_failure",
    message: boundedString(message, "Tangle cleanup transport error"),
    retryable,
  });
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "transport error";
  return message.slice(0, MAX_STRING_LENGTH);
}
