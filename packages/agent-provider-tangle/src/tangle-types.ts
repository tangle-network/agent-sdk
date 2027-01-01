import type { CliAuthReference } from "@tangle-network/sandbox/auth";
import type {
  BackendConfig, BackendRegistryEntry,
  BackendRegistryResponse,
  BackendType,
  CreateSandboxOptions,
  ExecResult as SandboxExecResult,
  PromptOptions,
  PromptResult,
  SandboxInstance,
  SandboxEvent,
} from "@tangle-network/sandbox";
import type {
  AgentRunCancellationAcknowledgement,
  AgentRunCancellationRequest,
  AgentRunModelChangeAcknowledgement,
  AgentRunModelChangeRequest,
  AgentRunSteerRequest,
  AgentRunSteerAcknowledgement,
  AgentInteractiveSessionControlClaim,
  AgentInteractiveSessionControlClaimAcknowledgement,
  AgentInteractiveSessionControlClaimRequest,
  AgentInteractiveSessionAttach,
  AgentInteractiveSessionPromptAcknowledgement,
  AgentInteractiveSessionPromptCommand,
  AgentInteractiveSessionRef,
  AgentInteractiveSessionStart,
  AgentInteractiveSessionStatus,
  AgentInteractiveSessionStopAcknowledgement,
  AgentInteractiveSessionStopCommand,
  AgentInteractiveTerminalSession,
  ConfidentialAttestation,
  ConfidentialExecutionEnvironment,
  InputPart,
  InteractionRequest,
  InteractionResponseCommand,
} from "@tangle-network/agent-interface";
import type {
  AgentEnvironmentCapabilities,
  AgentEnvironmentProvider,
  CreateAgentEnvironmentInput,
  ProxySecretBinding,
  ProxySecretCapabilities,
} from "@tangle-network/agent-interface/environment-provider";

/**
 * The platform verdict for the create call that returned a sandbox.
 * `created` means the call allocated the sandbox; `idempotent_replay` means an
 * earlier call with the same idempotency key allocated it; `unknown` means the
 * platform cannot prove either outcome.
 */
export interface NativeCaptureProofLike {
  hostId: string;
  containerId: string;
  imageId: string;
  bundleRevision: string;
  bundleChecksum: string;
}

export interface SandboxCreateReceiptLike {
  outcome: "created" | "idempotent_replay" | "unknown";
  idempotencyKeyApplied: boolean;
  captureProof?: NativeCaptureProofLike;
}

export interface TangleExactProcessOptions {
  teamId?: string;
}

export type TangleCreateSandboxOptions = Omit<CreateSandboxOptions, "secrets" | "backend" | "proxySecrets"> & { backend?: BackendConfig & Omit<NonNullable<BackendConfig["model"]>, "model"> & { modelId?: string }; secrets?: "all" | Extract<CreateAgentEnvironmentInput["secrets"], unknown[]>; proxySecrets?: CreateAgentEnvironmentInput["proxySecrets"] };

export interface SandboxClientLike {
  readonly secrets?: AgentEnvironmentProvider["secrets"];
  capabilities?(): Promise<{ proxySecrets?: ProxySecretCapabilities } | null>;
  create(
    options?: TangleCreateSandboxOptions,
    requestOptions?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<SandboxInstanceLike>;
  /**
   * SDK HttpClient transport, present on `Sandbox` and `TangleSandboxClient`.
   * Retained control requires it: the provider mints a lazy probe instance
   * over this surface to read the linked SDK's method surface before any
   * sandbox exists. An object-spread wrapper (`{ ...client }`) drops class
   * prototype methods including this one, so such a wrapper never claims
   * retained control; pass the SDK client itself or delegate its methods.
   */
  fetch?(
    path: string,
    options?: RequestInit,
    fetchOptions?: { timeoutMs?: number }
  ): Promise<Response>;
  /** Canonical backend catalog served by authenticated `/v1/backends`. */
  listBackends?(): Promise<BackendRegistryResponse>;
  /** Lookup over the same canonical backend catalog, when the SDK provides it. */
  getBackend?(type: string): Promise<BackendRegistryEntry | undefined>;
  get?(
    id: string,
    requestOptions?: { signal?: AbortSignal; retry?: { attempts: number } }
  ): Promise<SandboxInstanceLike | null>;
  /**
   * Poll a sandbox to `running` by id, and report a provision failure with the
   * platform's own reason. It resolves a second instance for the same id, so a
   * caller that holds the created instance refreshes that instance afterwards.
   */
  waitForRunning?(
    id: string,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<SandboxInstanceLike>;
  list?(options?: {
    scope?: string;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  }): Promise<SandboxInstanceLike[]>;
  describePlacement?(box: SandboxInstanceLike): unknown;
  /** Account usage counters for the credential behind this client. */
  usage?(): Promise<SandboxAccountUsageLike>;
  /** Plan, credit balance, and concurrency ceiling for the account. */
  subscription?(): Promise<SandboxSubscriptionLike>;
}

/** The account usage counters the observation reads. */
export interface SandboxAccountUsageLike {
  activeSandboxes: number;
  periodStart: Date | string;
  periodEnd: Date | string;
}

/** Observation omits negative credit and unlimited concurrency instead of clamping them. */
export interface SandboxSubscriptionLike {
  plan: string;
  creditsAvailableUsd: number;
  maxConcurrentSandboxes: number;
}

/**
 * The `GET /capabilities` document as this adapter reads it: what the DEPLOYED
 * sidecar image compiled in, not which methods the linked SDK class carries.
 *
 * Every capability flag this shape declares gates a claim the adapter makes,
 * and the wire document's other flags are absent here because the adapter does
 * not act on them yet. Every field is optional, and the document's own
 * convention is that a missing flag means "unknown to that image", never
 * false. The linked SDK parses a v1 wire body strictly, but this adapter reads
 * any `SandboxInstanceLike`, so it never assumes a flag was validated: an
 * absent field reaches the claim as unknown instead of being coerced. The
 * SDK's `SandboxRuntimeCapabilities` is assignable to this shape;
 * `deployment-capabilities.test.ts` pins that against the published type.
 */
export interface SandboxRuntimeCapabilityDocument {
  schema?: number;
  /** The selected runtime resolves stored-secret native authentication references. */
  cliAuthReferences?: boolean;
  proxySecrets?: ProxySecretCapabilities;
  claudeTokenContinuations?: boolean;
  codexCredentialContinuations?: boolean;
  /** Owner-authorized OpenCode apiKeyEnv rebinds retain the session HOME. */
  opencodeCredentialContinuations?: boolean;
  nativeSessionCaptureVersion?: number;
  nativeSessionCaptureHarnesses?: readonly string[];
  structuredOutput?: { jsonSchema?: readonly string[] };
  agentInterface?: string;
  sidecarVersion?: string;
  image?: string;
  dispatch?: {
    /** Run requests accept a caller-supplied exact `runControlRef`. */
    runControlRef?: boolean;
    /** Installed SDK and Sidecar bind creation of a successor to its exact predecessor. */
    previousRun?: boolean;
    /** Admission echoes the executionId the request named. */
    executionIdOnAdmission?: boolean;
  };
  cancel?: {
    /** Cancellation accepts the canonical digest-bound request. */
    canonicalRunCancellation?: boolean;
    /** Cancellation binds to the run's request digest. */
    digestBound?: boolean;
    /** Replaying an operation id returns the stored acknowledgement. */
    idempotent?: boolean;
  };
  runs?: {
    /** Status and results select one execution of a session. */
    executionScopedStatus?: boolean;
    /** Buffered run events replay by execution. */
    eventReplay?: boolean;
  };
  interactions?: {
    /**
     * The interaction route records every acknowledged resolution durably:
     * repeating a response replays the recorded resolution, a different answer
     * for a recorded resolution raises a conflict, and the deployment refuses
     * rather than acknowledge a resolution it cannot record. Absent on an
     * image that predates the flag, which is unknown and never a claim.
     */
    responseDedupe?: boolean;
  };
  interactiveAgent?: {
    /** Start binds one native TUI to the requested session id. */
    start?: boolean;
    /** Status returns durable running, exited, stopped, or lost state. */
    status?: boolean;
    /** Attach reaches the existing TUI and never creates a shell. */
    attach?: boolean;
    /** The deployment owns exact control claims and generation fencing. */
    control?: boolean;
    /** Prompt input is sent to that existing TUI. */
    sendPrompt?: boolean;
    /** Stop reaps the exact TUI and records its terminal state. */
    stop?: boolean;
  };
}

export interface SandboxProcessStatusLike {
  pid: number;
  running: boolean;
  exitCode: number;
  exitSignal?: string;
}

export interface SandboxProcessLike {
  readonly pid: number;
  status(): Promise<SandboxProcessStatusLike>;
  wait(): Promise<number>;
  kill(signal?: "SIGKILL", options?: { tree?: boolean }): Promise<void>;
  stdout(): AsyncIterable<string>;
  stderr(): AsyncIterable<string>;
}

export interface SandboxProcessManagerLike {
  list(): Promise<SandboxProcessStatusLike[]>;
  get(pid: number): Promise<SandboxProcessLike | null>;
  spawnExact(
    executable: string,
    args: readonly string[],
    options?: {
      cwd?: string;
      env?: Record<string, string>;
      inheritEnv?: boolean;
      stdin?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    }
  ): Promise<SandboxProcessLike>;
}

/**
 * The connection fields this adapter reads.
 *
 * The Sandbox connection object also carries a bearer token and its expiry.
 * Neither is declared here, so no code path can copy a credential into an
 * observation: the adapter reads the runtime URL and nothing else.
 */
export interface SandboxConnectionLike {
  runtimeUrl?: string;
}

/**
 * The keyed snapshot acknowledgement exposed by the Sandbox SDK.
 *
 * Every structural type below declares only the fields this adapter reads. A
 * newer SDK may return more, and an unread field never becomes a contract.
 */
export interface SandboxSnapshotResultLike {
  snapshotId: string;
  createdAt: Date | string;
  tags: string[];
  idempotency?: {
    outcome: "created" | "replayed";
    requestDigest: string;
  };
}

/** Snapshot metadata returned by the managed Sandbox storage service. */
export interface SandboxSnapshotInfoLike {
  snapshotId: string;
  sandboxId: string;
  createdAt: Date | string;
  tags: string[];
}

/** A deletion result must state what the platform actually did. */
export interface SandboxSnapshotDeleteAcknowledgementLike {
  snapshotId: string;
  outcome: "deleted" | "already_absent" | "unknown";
  /** What the 2xx body itself said; `outcome` folds a missing field and an explicit `unknown`. */
  response?: {
    attestation?: {
      outcome?: "deleted" | "already_absent" | "unknown" | "missing" | "unrecognized";
    };
  };
}

/** Result returned by the SDK's durable operation lookup route. */
export interface SandboxWorkspaceOperationLookupLike {
  outcome: "found" | "not_found" | "conflict" | "unknown";
  kind: "checkpoint" | "fork";
  state?: "pending" | "succeeded" | "failed";
  /** The durable operation result, when the service records one. */
  result?: Record<string, unknown>;
}

/** Fan-out acknowledgement returned by SandboxInstance.fork(). */
export interface SandboxForkAcknowledgementLike {
  children: SandboxInstanceLike[];
  requestedCount: number;
  materializedCount: number;
  complete: boolean;
  idempotency?: {
    outcome: "created" | "replayed";
    requestDigest: string;
  };
}

/** A forked Sandbox child can be destroyed with an explicit outcome. */
export interface SandboxDeleteAcknowledgementLike {
  sandboxId: string;
  outcome: "accepted" | "destroyed" | "already_absent" | "unknown";
  /** With `accepted`: resolves once the sandbox is deleted, and throws if it was not. */
  operation?: {
    wait(options?: { signal?: AbortSignal }): Promise<{ result?: { deleted?: boolean } }>;
  };
}

/** Raw TEE evidence returned by Sandbox, before provider-key verification. */
export interface SandboxTeeAttestationReportLike {
  tee_type: string;
  evidence: number[];
  measurement: number[];
  timestamp: number;
}

export interface SandboxTeeAttestationResponseLike {
  sandbox_id: string;
  attestation: SandboxTeeAttestationReportLike;
  attestationNonce?: string;
}

/**
 * Evidence returned by an external TEE verifier after it checks the raw quote.
 * The provider never derives these fields from request metadata or the quote.
 */
export interface TangleConfidentialAttestationVerification {
  providerKeyId: string;
  providerSignature: string;
  /** Optional verifier-normalized measurement, checked against raw evidence. */
  measurement?: `sha256:${string}`;
}

/**
 * Provider-owned trust boundary for TEE evidence.
 * Return `null` when the quote, nonce, key, or policy is not trusted.
 */
export type TangleConfidentialAttestationVerifier = (input: {
  report: SandboxTeeAttestationReportLike;
  expected: ConfidentialExecutionEnvironment;
  attestation: ConfidentialAttestation;
}) =>
  | TangleConfidentialAttestationVerification
  | null
  | Promise<TangleConfidentialAttestationVerification | null>;

/** Live cgroup sample for one sandbox. `null` fields mean the host reported none. */
export interface SandboxResourceUsageLike {
  memoryCurrentMb: number;
  memoryPeakMb: number | null;
  memoryLimitMb: number | null;
  cpuUsageUsec: number;
  sampledAtMs: number;
}

/**
 * The GPU lease fields the observation reads: the accelerator actually
 * attached, and the compute cost charged for it. `billing` exists after the
 * lease stops; `estimatedCustomerCostUsd` is the running estimate before that.
 */
export interface SandboxGpuLeaseLike {
  accelerator: { kind: string; count: number; memoryMB?: number };
  region?: string;
  billing?: { customerCostUsd: number };
  estimatedCustomerCostUsd?: number;
}

/** Interactive terminal metadata the runtime reports for one PTY. */
export interface SandboxTerminalInfoLike {
  sessionId: string;
  connectionId?: string;
  name?: string;
  shell?: string;
  command?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  createdAt?: string;
  lastActivityAt?: string;
  isRunning?: boolean;
  exitCode?: number;
  exitSignal?: string;
}

/** The `ready` acknowledgement the terminal WebSocket returns on attach. */
export interface SandboxTerminalReadyLike {
  connectionId: string;
  sessionId: string;
  /** True when the runtime reattached an existing PTY and replays its history. */
  restored: boolean;
  /** How long the runtime keeps the PTY alive after this socket closes. */
  detachTimeoutMs: number;
}

/** Callbacks bound before the terminal socket opens. */
export interface SandboxTerminalHandlersLike {
  onData?: (data: Uint8Array) => void;
  onReady?: (info: SandboxTerminalReadyLike) => void;
  onExit?: (info: { exitCode?: number; exitSignal?: string }) => void;
  onError?: (error: Error) => void;
  onClose?: (code: number, reason: string) => void;
}

/** One live terminal WebSocket. */
export interface SandboxTerminalStreamLike {
  readonly connectionId: string;
  readonly ready: SandboxTerminalReadyLike;
  readonly isOpen: boolean;
  write(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  close(): Promise<void>;
}

/**
 * The terminal surface this adapter binds: metadata lookup plus the live PTY
 * attach. Reusing a connection id reattaches an existing PTY and replays its
 * buffered output; a new id starts a shell or the requested command.
 */
export interface SandboxTerminalsLike {
  get(sessionId: string): Promise<SandboxTerminalInfoLike | null>;
  attach(
    connectionId: string,
    options?: {
      cols?: number;
      rows?: number;
      command?: string;
      cwd?: string;
      handlers?: SandboxTerminalHandlersLike;
    }
  ): Promise<SandboxTerminalStreamLike>;
}

/** Start result returned by the Sandbox exact interactive-session route. */
export type SandboxInteractiveSessionStartResultLike =
  | {
      state: "running";
      ref: AgentInteractiveSessionRef;
      control: AgentInteractiveSessionControlClaim;
      streamUrl: string;
    }
  | {
      state: "exited";
      ref: AgentInteractiveSessionRef;
      control: AgentInteractiveSessionControlClaim;
      endedAt: string;
      exitCode?: number;
      exitSignal?: string;
      reason: "exited" | "stopped" | "lost";
    };

/** Existing Sandbox SDK handle for one coding harness's native TUI. */
export interface SandboxInteractiveSessionLike {
  start(
    request: AgentInteractiveSessionStart,
    options?: { signal?: AbortSignal }
  ): Promise<SandboxInteractiveSessionStartResultLike>;
  claimControl(
    request: AgentInteractiveSessionControlClaimRequest,
    options?: { signal?: AbortSignal }
  ): Promise<AgentInteractiveSessionControlClaimAcknowledgement>;
  status(options?: {
    signal?: AbortSignal;
  }): Promise<AgentInteractiveSessionStatus | null>;
  attachAgentTerminal(
    request: AgentInteractiveSessionAttach,
    options?: { signal?: AbortSignal }
  ): Promise<AgentInteractiveTerminalSession>;
  /** Confirm that this claim is still the current writable generation. */
  validateControl(
    control: AgentInteractiveSessionControlClaim,
    options?: { signal?: AbortSignal }
  ): Promise<void>;
  sendPrompt(
    command: AgentInteractiveSessionPromptCommand,
    options?: { signal?: AbortSignal }
  ): Promise<AgentInteractiveSessionPromptAcknowledgement>;
  stop(
    command: AgentInteractiveSessionStopCommand,
    options?: { signal?: AbortSignal }
  ): Promise<AgentInteractiveSessionStopAcknowledgement>;
}

export interface SandboxInstanceLike {
  id: string;
  /** The linked SDK owns retained-stop request and publication response validation. */
  stop?: SandboxInstance["stop"];
  createSession?: SandboxInstance["createSession"];
  readonly proxySecretReceipt?: SandboxInstance["proxySecretReceipt"];
  readonly modelSendBudget?: Pick<SandboxInstance["modelSendBudget"], "get"> &
    Partial<Pick<SandboxInstance["modelSendBudget"], "close">>;
  preparePublicProfileRevision?: SandboxInstance["preparePublicProfileRevision"];
  prepareSecretProfileRevision?: SandboxInstance["prepareSecretProfileRevision"];
  name?: string;
  status?: unknown;
  metadata?: Record<string, unknown>;
  /** Current backend reported by this sandbox's runtime. */
  backend?: { status(): Promise<{ type: string }> };
  /** Network location of the sandbox runtime, without its bearer. */
  connection?: SandboxConnectionLike;
  /** The platform's name for the files it holds now. A disk made anew has another one. */
  readonly filesystemIncarnationId?: SandboxInstance["filesystemIncarnationId"];
  /** How those files came there; `restored`: from a backup. */
  readonly filesystemIncarnationProvenance?: SandboxInstance["filesystemIncarnationProvenance"];
  readonly filesystemIncarnationReadiness?: SandboxInstance["filesystemIncarnationReadiness"];
  /** The phase under the status `stopped`: a sandbox that is `suspending` can still run. */
  readonly lifecycleState?: SandboxInstance["lifecycleState"];
  /** When its current stop began. A resume that succeeds clears it. */
  readonly suspendedAt?: SandboxInstance["suspendedAt"];
  /** When the platform retires this sandbox, when it set a lifetime. */
  expiresAt?: Date | string;
  /** Stable platform creation time, returned by branch child descriptions. */
  createdAt?: Date | string;
  /** GPU lease attached at create time, when one was requested. */
  gpuLease?: SandboxGpuLeaseLike;
  streamPrompt(
    message: string | InputPart[],
    options?: PromptOptions
  ): AsyncIterable<SandboxEvent>;
  prompt?(
    message: string | InputPart[],
    options?: PromptOptions
  ): Promise<PromptResult>;
  dispatchPrompt?(
    message: string | InputPart[],
    options?: PromptOptions
  ): Promise<unknown>;
  session?(id: string, options?: { signal?: AbortSignal }): SandboxSessionLike;
  /** Owner-authorized named grant; material never crosses this consumer boundary. */
  grantNativeCredential?(
    grant: { harness: "claude-code" | "codex"; cliAuth: CliAuthReference; proxySecrets?: ProxySecretBinding[]; expectedProxySecretGeneration?: number; requireInPlace?: boolean },
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
  egress?: {
    get(options?: { signal?: AbortSignal }): Promise<unknown>;
    update?(
      update: NonNullable<CreateSandboxOptions["egressPolicy"]> | { proxySecrets: ProxySecretBinding[]; expectedProxySecretGeneration: number; requireInPlace: true },
      options?: { signal?: AbortSignal },
    ): Promise<unknown>;
  };
  read?(
    path: string,
    options?: { sessionId?: string; signal?: AbortSignal }
  ): Promise<string>;
  write?(
    path: string,
    content: string,
    options?: { sessionId?: string; signal?: AbortSignal }
  ): Promise<unknown>;
  exec?(command: string, options?: unknown): Promise<SandboxExecResult>;
  fs?: {
    supportsWriteMode?: true;
    supportsBoundedDownload?: true;
    download?(
      remotePath: string,
      localPath: string,
      options?: { overwrite?: boolean; maxBytes?: number; expectedSize?: number; signal?: AbortSignal }
    ): Promise<void | { sizeBytes: number; sha256: string }>;
    /** A directory's tar.gz bytes as one stream; the caller reads it to the end or cancels it. */
    openArchive?(remoteDir: string, options?: { signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
    stat(path: string): Promise<{ size: number; isFile: boolean }>;
    list?(path: string, options?: { all?: boolean; long?: boolean }): Promise<Array<{
      name: string;
      path: string;
      size: number;
      isDir: boolean;
      isFile: boolean;
      isSymlink: boolean;
      permissions: number;
      owner?: string;
      group?: string;
      modTime?: Date | string;
      accessTime?: Date | string;
    }>>;
    usage?(path: string): Promise<{
      sizeBytes: number;
      fileCount: number;
      directoryCount: number;
      complete: boolean;
      skippedEntries: number;
    }>;
    readBatch(
      paths: string[],
      options?: { encoding?: "utf8" | "base64" }
    ): Promise<{
      files: Array<{
        path: string;
        content: string;
        encoding: "utf8" | "base64";
        size: number;
        hash?: string;
      }>;
      errors: Array<{ path: string; error: string; code?: string }>;
    }>;
    write(
      path: string,
      content: string,
      options: { encoding: "base64"; mode: number }
    ): Promise<unknown>;
  };
  process?: SandboxProcessManagerLike;
  /**
   * Capability discovery against the deployment behind this sandbox. Absent
   * on a Sandbox SDK older than 0.22.0, which is why every call site feature-
   * detects it: an older SDK cannot read deployment truth, so the adapter
   * claims no retained control rather than trusting its own method surface.
   * Resolves to null when the deployment cannot disclose a document this SDK
   * reads; a malformed document throws.
   */
  capabilities?(): Promise<SandboxRuntimeCapabilityDocument | null>;
  /**
   * Live cgroup sample for the whole sandbox. Resolves to null when the host
   * collects no cgroup statistics, which the observation reports as an absent
   * measurement rather than a zero.
   */
  resourceUsage?(): Promise<SandboxResourceUsageLike | null>;
  /** Interactive terminal transport. Absent on a client that cannot serve a PTY. */
  terminals?: SandboxTerminalsLike;
  /**
   * The platform verdict for the create call that returned this instance.
   * Absent on a Sandbox SDK older than 0.30.1; null for an instance resolved
   * by id or when the platform reported no receipt.
   */
  createReceipt?(): SandboxCreateReceiptLike | null;
  /** Fresh server proof for this container incarnation. */
  captureProof?(): NativeCaptureProofLike | null | undefined;
  /**
   * Hold until this sandbox reaches a lifecycle status, refreshing this
   * instance in place. Preferred over the client-side wait because the created
   * instance keeps its create receipt and gains its runtime connection.
   */
  waitFor?(
    status: "running",
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<void>;
  refresh?(signal?: AbortSignal): Promise<void>;
  /**
   * Resume a stopped sandbox. An idle or lifetime suspend stops the container
   * and preserves the workspace; nothing resumes it on access.
   */
  resume?(options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<void>;
  delete?(options?: { signal?: AbortSignal; until?: "removed" }): Promise<unknown>;
  /** Managed whole-workspace checkpoint operation. */
  snapshot?(options?: {
    tags?: string[];
    idempotencyKey?: string;
  }): Promise<SandboxSnapshotResultLike>;
  /** Recover checkpoint metadata after a provider process restart. */
  listSnapshots?(): Promise<SandboxSnapshotInfoLike[]>;
  /** Delete one managed checkpoint. */
  deleteSnapshot?(
    snapshotId: string,
    options?: Parameters<SandboxInstance["deleteSnapshot"]>[1]
  ): Promise<SandboxSnapshotDeleteAcknowledgementLike>;
  /** Ask the service for the state of a keyed checkpoint operation. */
  getSnapshotOperation?(
    idempotencyKey: string,
    options?: { tags?: string[] }
  ): Promise<SandboxWorkspaceOperationLookupLike>;
  /** Managed copy-on-write fork operation. */
  fork?(
    count: number,
    options?: { metadata?: Record<string, unknown>; idempotencyKey?: string }
  ): Promise<SandboxForkAcknowledgementLike>;
  /** Recover fork state after a provider process restart. */
  getForkOperation?(
    idempotencyKey: string,
    options: {
      count: number;
      metadata?: Record<string, unknown>;
    }
  ): Promise<SandboxWorkspaceOperationLookupLike>;
  /** Raw TEE quote and measurement; verification stays outside Sandbox. */
  getTeeAttestation?(options?: {
    attestationNonce?: string;
  }): Promise<SandboxTeeAttestationResponseLike>;
}

/** Exact observed attempts within one Sidecar execution. */
export interface TangleEvidenceAttemptLike {
  executionId: string;
  ordinal: number;
  providerSessionId: string;
  nativeSessionIds: string[];
  processIds: string[];
  outcome: "succeeded" | "failed" | "cancelled" | "unknown";
  missingReasons: string[];
}

export interface TangleEvidenceSourceLike {
  executionId: string;
  sourceId: string;
  backendType: string;
  runtimeHome: string;
  credentialPaths: string[];
}

export type TangleRawEvidenceLike =
    | {
        status: "captured" | "partial";
        sessionId: string;
        backendType: string;
        nativeSessionId?: string | null;
        proofStatus?: "verified" | "unverified";
        containerId?: string;
        sidecarImageDigest: string;
        sidecarBundleRevision: string;
        sidecarBundleChecksum?: string;
        evidenceSources: TangleEvidenceSourceLike[];
        nativeRoots: Array<{ rootScope: "session-home" | "workspace-session"; path: string; sourceId?: string }>;
        inventory: Record<string, number>;
        files: Array<{
          sourceId?: string;
          rootScope: "session-home" | "workspace-session";
          path: string;
          kind: "file" | "directory" | "symlink";
          mode: number;
          uid: number;
          gid: number;
          mtimeMs: number;
          ctimeMs: number;
          sizeBytes: number;
          sha256?: string;
          contentBase64?: string;
          linkTarget?: string;
        }>;
        processIo: Array<{
          sourceId?: string;
          processId: string;
          executionId?: string;
          ordinal?: number;
          providerSessionId?: string;
          sequence: number;
          at: string;
          stream: "stdin" | "stdout" | "stderr" | "protocol";
          sizeBytes: number;
          sha256: string;
          contentBase64: string;
          metadata?: unknown;
        }>;
        /** Exact original spool for every readable source. */
        processSources: Array<{ sourceId: string; contentBase64: string; sizeBytes: number; sha256: string }>;
        processTerminals: Array<{
          sourceId?: string;
          processId: string;
          executionId?: string;
          ordinal?: number;
          providerSessionId?: string;
          sequence: number;
          at: string;
          result: {
            code: number | null;
            signal: string | null;
            timedOut: boolean;
            timeoutReason: string | null;
            captureError: string | null;
            spawnError?: string;
          };
        }>;
        events: unknown[];
        excluded: Array<{
          sourceId?: string;
          rootScope: "session-home" | "workspace-session";
          path: string;
          kind: "file" | "directory" | "symlink";
          mode: number;
          uid: number;
          gid: number;
          mtimeMs: number;
          ctimeMs: number;
          sizeBytes: number;
          reason: "credential";
        }>;
        attempts: TangleEvidenceAttemptLike[];
        skipped?: Array<{ rootScope: "session-home" | "workspace-session"; path: string; reason: string; sourceId?: string }>;
        completeness: { nativeStore: boolean; processIo: boolean; events: boolean };
        coverageComplete: boolean;
        missingReasons: string[];
      }
    | {
        status: "unavailable";
        sessionId: string;
        backendType: string;
        nativeSessionId?: string;
        reason: string;
      };

export interface SandboxSessionLike {
  readonly id: string;
  messages?(options?: { limit?: number; offset?: number; since?: number }): Promise<unknown[]>;
  /** The SDK returns generic records. Validate their shape before retaining any bytes. */
  rawEvidence?(): Promise<unknown>;
  /** Bounded, hash-verified native archive; unavailable servers must not fall back to aggregate JSON. */
  exportRawEvidence?(destination: string, options: {
    maxBytes: number;
    maxFiles: number;
    maxArchiveBytes?: number;
    /** Session-home directories whose files are listed with metadata only; ignored by an older SDK. */
    omitContent?: readonly string[];
    signal?: AbortSignal;
  }): Promise<unknown>;
  /** Exact native coding-agent TUI bound to this session id. */
  interactive?(options?: {
    ref?: AgentInteractiveSessionRef;
    control?: AgentInteractiveSessionControlClaim;
  }): unknown;
  status(options?: { signal?: AbortSignal }): Promise<unknown | null>;
  events(options?: {
    since?: string;
    executionId?: string;
    signal?: AbortSignal;
  }): AsyncIterable<SandboxEvent>;
  result(options?: {
    executionId?: string;
    signal?: AbortSignal;
  }): Promise<PromptResult>;
  prompt(
    message: string | InputPart[],
    options?: PromptOptions
  ): Promise<PromptResult>;
  interrupt(options?: {
    executionId?: string;
    signal?: AbortSignal;
  }): Promise<{ cancelled: boolean }>;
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
    options?: { signal?: AbortSignal }
  ): Promise<AgentRunCancellationAcknowledgement>;
  /**
   * Every ask still awaiting a response on this session. The adapter reads the
   * answer spec from here to refuse an answer the ask does not accept, so an
   * ask that has already left the outstanding set is absent rather than an
   * error. Absent on a Sandbox SDK that cannot list the outstanding set.
   */
  interactions?(options?: {
    signal?: AbortSignal;
  }): Promise<readonly InteractionRequest[]>;
  /**
   * Deliver one digest-bound response to the exact ask its binding names.
   *
   * The result carries the acknowledgement the deployment's durable record
   * produced, and `serverResult` carries that record itself. Absent on a
   * Sandbox SDK older than 0.23.0, whose response path selected an ask by
   * position rather than by id.
   */
  respondToInteraction?(
    command: InteractionResponseCommand,
    options?: { signal?: AbortSignal }
  ): Promise<SandboxInteractionCommandResultLike>;
}

/**
 * The Sandbox SDK's reply to one response command.
 *
 * Both members are read as unvalidated wire content: the acknowledgement
 * reaches the canonical schema before this adapter returns it, and the
 * resolution is read only for the two facts the acknowledgement cannot
 * carry — whether the deployment confirmed delivery, and the digest of the
 * response a conflicting resolution already holds.
 */
export interface SandboxInteractionCommandResultLike {
  acknowledgement: unknown;
  serverResult?: {
    status?: unknown;
    delivered?: unknown;
    existingResponseDigest?: unknown;
    [key: string]: unknown;
  };
}

export type TangleModelCredentials =
  | { apiKeyEnv: string; baseUrl: string; proxySecrets?: ProxySecretBinding[] }
  | { cliAuth: CliAuthReference; proxySecrets?: ProxySecretBinding[] };

/** Select one public stored-secret reference for a stable create or fresh-turn identity. */
export type TangleModelCredentialResolver = ((
  input: Readonly<CreateAgentEnvironmentInput>,
) => TangleModelCredentials | undefined | Promise<TangleModelCredentials | undefined>) & {
  /** Read-only owner route check; no seat selection, binding or secret access. */
  validate?: NonNullable<AgentEnvironmentProvider["validateProfile"]>;
};

export interface TangleProviderOptions {
  client: SandboxClientLike;
  name?: string;
  /** Overrides an inline profile's harness when create() names no backend. */
  defaultBackend?: BackendType;
  /** Require the selected Sandbox host to prove native session capture for every create. */
  requireNativeSessionCapture?: boolean;
  /** Disposable managed-agent workspaces use Sandbox scratch storage and never restore a checkpoint. */
  ephemeral?: boolean;
  /**
   * Available stored credentials selected through exact profile credential intent.
   * Managed profiles skip selectors and native references; explicit managed intent skips all references.
   * Unmarked legacy profiles retain their static API reference and grant only its selected secret.
   * Subscription selections grant only their selected secret and record its public reference.
   * A resolver is called again for each fresh native turn with the exact profile and a stable
   * environment/session/turn key. Exact execution replay never selects again. Turn selection
   * requires a runtime proving Claude token continuity and the SDK named-grant method.
   * Cannot be combined with mapCreateInput; never accepts credential values or model overrides.
   */
  modelCredentials?: TangleModelCredentials | TangleModelCredentialResolver;
  capabilities?:
    | AgentEnvironmentCapabilities
    | (() =>
        | AgentEnvironmentCapabilities
        | Promise<AgentEnvironmentCapabilities>);
  validateProfile?: AgentEnvironmentProvider["validateProfile"];
  /** Replaces the default mapping, including its backend and profile selection. */
  mapCreateInput?: (input: CreateAgentEnvironmentInput) => TangleCreateSandboxOptions;
  exactProcess?: TangleExactProcessOptions;
  /**
   * Passed to the HTTP Sandbox creation request and the subsequent wait for
   * `running`. A client that ignores create request options keeps its own
   * create timeout. Defaults to `DEFAULT_TANGLE_READY_TIMEOUT_MS`, exported
   * from this package (120 seconds).
   */
  readyTimeoutMs?: number;
  /** External provider-key and measurement verifier for confidential forks. */
  confidentialAttestationVerifier?: TangleConfidentialAttestationVerifier;
}
