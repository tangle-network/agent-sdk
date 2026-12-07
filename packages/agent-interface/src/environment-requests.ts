import {
  canonicalCandidateDigest,
  canonicalCandidateJson,
  sha256DigestSchema,
} from "./agent-candidate-schema-common.js";
import type { Sha256Digest } from "./agent-candidate.js";
import type { CreateAgentEnvironmentInput } from "./environment-runtime.js";
import { deepFreeze } from "./deep-freeze.js";
import { z } from "zod";
import {
  boundedIdentifierSchema,
  boundedJsonRecordSchema,
  boundedStringSchema,
  CONTRACT_MAX_ARRAY_LENGTH,
} from "./contract-limits.js";
import { workspaceCwdSchema } from "./workspace-cwd.js";
import type { WorkspaceCwd } from "./workspace-cwd.js";
import { WorkspaceCheckpointRefSchema, type WorkspaceCheckpointRef } from "./workspace-checkpoint.js";

import type { AgentProfile } from "./agent-profile.js";
import { AgentWorkspaceSnapshotRefSchema, type AgentWorkspaceSnapshotRef } from "./workspace-snapshot.js";

/** Portable profile reference: inline profile or provider catalog id. */
export type AgentProfileRef = AgentProfile | string;

export type AgentEnvironmentStatus =
  | "pending"
  | "provisioning"
  | "running"
  | "stopped"
  | "failed"
  | "expired"
  | "unknown";

export type AgentSessionStatus =
  | AgentEnvironmentStatus
  | "completed"
  | "cancelled";

/** Outbound network modes an ordinary agent environment can request. */
export type AgentEnvironmentEgressMode = "open" | "strict" | "blocked";

/**
 * Outbound network policy for one agent environment.
 *
 * `open` permits every destination. `strict` permits only the named domains plus the model
 * endpoints the provider itself provisioned into the environment. `blocked` denies every
 * destination.
 *
 * A provider that cannot satisfy the requested mode must fail the create. It must never weaken
 * the policy and never widen it: a policy that differs from the request is invisible from inside
 * the environment, and the refusal it produces there reads as an authorization error that names
 * nothing.
 */
export type AgentEnvironmentEgressPolicy =
  | { mode: "open" }
  | { mode: "blocked" }
  | { mode: "strict"; allowDomains?: readonly AgentEnvironmentEgressAllowDomain[] };

/**
 * One allowed destination: a host, or a host whose resolved private addresses are also reachable
 * within the named CIDR ranges. This is the Sandbox platform's entry shape, carried verbatim.
 */
export type AgentEnvironmentEgressAllowDomain = string | { domain: string; allowPrivateIps: readonly string[] };

/**
 * A whitespace-only or outer-padded host matches nothing, so a policy carrying one is an
 * allowlist the caller believes is in force and is not. That is the same silent-weakening this
 * contract refuses everywhere else, so the entry is rejected rather than trimmed: trimming would
 * accept a typo and change what the caller asked for.
 */
export const AgentEnvironmentEgressAllowDomainSchema = z.union([
  boundedIdentifierSchema,
  z.strictObject({
    domain: boundedIdentifierSchema,
    allowPrivateIps: z.array(z.union([z.cidrv4(), z.cidrv6()])).min(1).max(100),
  }),
]) satisfies z.ZodType<AgentEnvironmentEgressAllowDomain>;

/** Runtime contract for the portable egress policy carried by providers. */
export const AgentEnvironmentEgressPolicySchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("open") }),
  z.strictObject({ mode: z.literal("blocked") }),
  z.strictObject({
    mode: z.literal("strict"),
    /**
     * Order does not change the policy, but it does change the create identity: this value is
     * canonicalized into {@link agentEnvironmentCreateInputDigest}, so two same-key creates whose
     * domains differ only in order are read as different creates and the second is refused. Build
     * the list in a stable order.
     */
    allowDomains: z.array(AgentEnvironmentEgressAllowDomainSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  }),
]) satisfies z.ZodType<AgentEnvironmentEgressPolicy>;

export interface WorkspaceRequest {
  /** Provider-specific environment/template id, for example "universal". */
  environment?: string;
  /** Container image or image alias when the provider supports image-backed workspaces. */
  image?: string;
  /** Repository to clone or mount before the agent runs. */
  repoUrl?: string;
  /** Git ref for {@link repoUrl}. */
  gitRef?: string;
  /**
   * Explicitly based working directory inside the environment or on the host.
   * Repository paths use `base: "repository"`; host paths use `base: "host"`.
   */
  cwd?: WorkspaceCwd;
  /**
   * Start the workspace from this durable checkpoint.
   *
   * The provider restores the checkpoint's files into the new environment before create returns,
   * or fails the create; it never returns an environment without them. The checkpoint's source
   * environment need not exist any more, which is how a caller continues work whose environment
   * was lost. Environment variables, secrets, egress and runtime attachments come from this create,
   * never from the source. A provider honors this field only when
   * {@link AgentEnvironmentCapabilities.create} states `workspaceCheckpoint: true`, and refuses a
   * checkpoint another provider took.
   */
  checkpoint?: WorkspaceCheckpointRef;
  /**
   * After {@link checkpoint} restore and before create returns, check these workspace-relative
   * paths' sha256 digests (issue #787). Requires create.workspaceCheckpointVerify. Bounded count.
   */
  checkpointVerify?: readonly WorkspaceCheckpointVerifyEntry[];
  /**
   * Restore an accepted portable workspace from authorized immutable artifact references before
   * create returns. This is independent of provider-native checkpoint IDs. The receiver verifies
   * manifest, archive, limits and source binding, and publishes into a fresh owned destination.
   * It refuses an occupied destination without changing it. Requires create.workspaceSnapshot.
   */
  snapshot?: AgentWorkspaceSnapshotRef;
  /** Opaque provider-native workspace fields. */
  providerOptions?: Record<string, unknown>;
}

/** One path whose sha256 must match after checkpoint restore (#787). */
export interface WorkspaceCheckpointVerifyEntry {
  path: string;
  sha256: Sha256Digest;
}

const WorkspaceCheckpointVerifyEntrySchema = z.strictObject({
  path: boundedStringSchema.min(1).max(1024).refine(
    (path) => !path.startsWith("/") && !path.includes("\0") && !path.split("/").includes(".."),
    "checkpointVerify path must be relative to the workspace root",
  ),
  sha256: sha256DigestSchema,
});

/** Runtime contract for the portable workspace request carried by providers. */
export const WorkspaceRequestSchema = z
  .strictObject({
    environment: boundedIdentifierSchema.optional(),
    image: boundedStringSchema.min(1).optional(),
    repoUrl: boundedStringSchema.min(1).optional(),
    gitRef: boundedIdentifierSchema.optional(),
    cwd: workspaceCwdSchema.optional(),
    checkpoint: WorkspaceCheckpointRefSchema.optional(),
    checkpointVerify: z.array(WorkspaceCheckpointVerifyEntrySchema).min(1).max(64).optional(),
    snapshot: AgentWorkspaceSnapshotRefSchema.optional(),
    providerOptions: boundedJsonRecordSchema.optional(),
  })
  .superRefine((workspace, refinement) => {
    const { snapshot, repoUrl, gitRef, checkpoint, checkpointVerify, cwd, environment, image } = workspace;
    const conflicts: [boolean, string, string][] = [
      [snapshot !== undefined && (repoUrl ?? gitRef ?? checkpoint) !== undefined, "snapshot", "workspace snapshot cannot be combined with another workspace source"],
      [snapshot !== undefined && cwd?.base === "host", "cwd", "workspace snapshot cwd must be relative to its restored repository"],
      [checkpoint !== undefined && repoUrl !== undefined, "checkpoint", "workspace cannot start from both a checkpoint and a repository"],
      [checkpointVerify !== undefined && checkpoint === undefined, "checkpointVerify", "checkpointVerify requires checkpoint"],
      [environment !== undefined && image !== undefined, "image", "workspace cannot specify both environment and image"],
      [gitRef !== undefined && repoUrl === undefined, "gitRef", "workspace gitRef requires repoUrl"],
    ];
    for (const [conflict, path, message] of conflicts) {
      if (conflict) refinement.addIssue({ code: "custom", path: [path], message });
    }
  }) satisfies z.ZodType<WorkspaceRequest>;

export interface ResourceRequest {
  cpu?: number;
  memoryMb?: number;
  diskMb?: number;
  gpu?: string;
  providerOptions?: Record<string, unknown>;
}

/** The resource request used by environment creation and accepted transfers. */
export const ResourceRequestSchema = z.strictObject({
  cpu: z.number().finite().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  memoryMb: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  diskMb: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  gpu: boundedIdentifierSchema.optional(),
  providerOptions: boundedJsonRecordSchema.optional(),
}) satisfies z.ZodType<ResourceRequest>;

export interface AgentEnvironmentQuery {
  name?: string;
  metadata?: Record<string, unknown>;
  providerOptions?: Record<string, unknown>;
}

export interface AgentEnvironmentSummary {
  id: string;
  provider: string;
  name?: string;
  status?: AgentEnvironmentStatus;
  metadata?: Record<string, unknown>;
}

export interface ExecRequest {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CheckpointRequest {
  name?: string;
  metadata?: Record<string, unknown>;
}

export interface CheckpointRef {
  id: string;
  provider?: string;
  metadata?: Record<string, unknown>;
}

export interface ForkRequest {
  name?: string;
  metadata?: Record<string, unknown>;
}

export interface PlacementInfo {
  kind: "local" | "sandbox" | "fleet" | "provider";
  sandboxId?: string;
  fleetId?: string;
  machineId?: string;
  region?: string;
  providerMetadata?: Record<string, unknown>;
}

/** Canonical create identity excludes the operation key and per-attempt abort signal.
 * Keyed creates require canonical JSON; unkeyed creates may retain opaque mapper values.
 * @internal */
export function agentEnvironmentCreateInputDigest(
  input: CreateAgentEnvironmentInput,
): Sha256Digest {
  const { idempotencyKey: _idempotencyKey, signal: _signal, ...material } = input;
  return canonicalCandidateDigest({
    kind: "agent-environment-create.v1",
    input: material,
  });
}

/** @internal State held by one provider adapter for keyed create retries. */
export interface AgentEnvironmentCreateIdempotencyRecord<T> {
  readonly digest: Sha256Digest;
  readonly pending: Promise<T>;
  environment?: T;
}

/** Same-key callers share one environment, with creation:"replayed" because they provisioned nothing.
 * Members must not read this; shallow replay views reject classes whose prototype would be lost.
 * @internal */
function replayedAgentEnvironmentView<T extends object>(
  environment: T,
): T {
  const prototype = Object.getPrototypeOf(environment) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(
      "a replayed agent environment view requires a plain object environment",
    );
  }
  return { ...environment, creation: "replayed" };
}

/** Coalesce concurrent keyed creates and reject changed-input collisions before another create effect.
 * The backing service retains keys across adapter reconstruction.
 * The creating call keeps the provider's verdict; subsequent same-key calls receive a replayed view.
 * Keyed callbacks receive an immutable canonical JSON snapshot shared by their digest, so later caller
 * mutation cannot change accepted input. Unkeyed callbacks retain opaque mapper values by identity.
 * @internal */
export async function createAgentEnvironmentWithIdempotency<T extends object>(
  records: Map<string, AgentEnvironmentCreateIdempotencyRecord<T>>,
  input: CreateAgentEnvironmentInput,
  create: (input: CreateAgentEnvironmentInput) => Promise<T>,
): Promise<T> {
  const { idempotencyKey: key, signal, ...material } = input;
  signal?.throwIfAborted();
  if (key === undefined) return create(input);

  const snapshot = deepFreeze(
    JSON.parse(canonicalCandidateJson(material)),
  ) as Omit<CreateAgentEnvironmentInput, "idempotencyKey" | "signal">;
  const acceptedInput = Object.freeze({
    ...snapshot,
    idempotencyKey: key,
    ...(signal === undefined ? {} : { signal }),
  });

  const digest = agentEnvironmentCreateInputDigest(acceptedInput);
  const existing = records.get(key);
  if (existing !== undefined) {
    if (existing.digest !== digest) {
      throw new Error(
        "agent environment create idempotency key conflicts with a different create input",
      );
    }
    return replayedAgentEnvironmentView(
      existing.environment ?? (await existing.pending),
    );
  }

  const pending = Promise.resolve().then(() => create(acceptedInput));
  const record: AgentEnvironmentCreateIdempotencyRecord<T> = {
    digest,
    pending,
  };
  records.set(key, record);
  try {
    const environment = await pending;
    if (records.get(key) === record) record.environment = environment;
    return environment;
  } catch (error) {
    if (records.get(key) === record) records.delete(key);
    throw error;
  }
}
