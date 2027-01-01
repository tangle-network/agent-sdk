import { posix } from "node:path";
import { DISABLED, type CreateSandboxOptions, type LifecyclePolicyOptions, type NetworkPolicyInput } from "@daytona/sdk/v2";
import {
  EnvironmentProviderError,
  environmentProviderErrorCodeForStatus,
  type AgentEnvironmentStatus,
} from "@tangle-network/agent-interface/environment-provider";
import { BOX_WORKSPACE_DIR, type BridgeSandboxCreateRequest } from "@tangle-network/agent-provider-cli-bridge/sandbox";

/** Create wait budget matching the 0.x `{ timeout: 600 }` create. */
export const CREATE_WAIT_SECONDS = 600;
/** Default Daytona Cloud lifetime cap unless the organization allows more. */
export const DEFAULT_LIFETIME_CAP_SECONDS = 86_400;
/** Previous 0.x create used a 600 s snapshot timeout. */
export const SNAPSHOT_WAIT_SECONDS = 600;
/** Box image builds can take several minutes; wait up to 30 minutes for ready. */
export const IMAGE_BUILD_WAIT_SECONDS = 1_800;

const CODE_TOOLBOX_LANGUAGE_LABEL = "code-toolbox-language";

/**
 * Map the bridge lifetime onto a v2 lifecycle policy.
 *
 * 0.x used `ttlMinutes` from `lifetimeMs`, `autoStopInterval: 0` (never idle-stop)
 * and `autoDeleteInterval: 0`. v2 has no auto-stop/auto-delete: the lifetime
 * timeout deletes the sandbox, and `DISABLED` idle expiry keeps a project idle
 * default from stopping a box the caller expects to stay up. The timeout is
 * never omitted: v2's platform default is 300 s.
 */
export function daytonaLifecyclePolicy(lifetimeMs: number): LifecyclePolicyOptions {
  return {
    timeoutSeconds: daytonaTimeoutSeconds(lifetimeMs),
    onTimeout: "delete",
    idleExpirySeconds: DISABLED,
  };
}

/** Whole seconds of wall-clock lifetime; at least 1 so v2 accepts the timeout. */
export function daytonaTimeoutSeconds(lifetimeMs: number): number {
  if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0) return 1;
  return Math.max(1, Math.ceil(lifetimeMs / 1000));
}

/** True when the requested lifetime exceeds Daytona Cloud's default 24 h cap. */
export function exceedsDefaultLifetimeCap(lifetimeMs: number): boolean {
  return daytonaTimeoutSeconds(lifetimeMs) > DEFAULT_LIFETIME_CAP_SECONDS;
}

export function daytonaNetworkPolicy(
  egress: BridgeSandboxCreateRequest["egress"],
): NetworkPolicyInput | undefined {
  if (egress?.mode === "blocked") return { blockAll: true };
  if (egress?.mode === "strict") return { blockAll: true, allowDomains: [...egress.allowDomains] };
  return undefined;
}

export function daytonaCreateOptions(
  request: BridgeSandboxCreateRequest,
  extras: { region?: string; idempotencyKey: string },
): CreateSandboxOptions {
  const networkPolicy = daytonaNetworkPolicy(request.egress);
  return {
    user: "node",
    ...(request.name === undefined ? {} : { name: request.name }),
    labels: { ...request.metadata },
    env: request.env,
    waitSeconds: CREATE_WAIT_SECONDS,
    lifecyclePolicy: daytonaLifecyclePolicy(request.lifetimeMs),
    idempotencyKey: extras.idempotencyKey,
    ...(extras.region === undefined ? {} : { region: extras.region }),
    ...(networkPolicy === undefined ? {} : { networkPolicy }),
  };
}

export function daytonaImageRef(request: BridgeSandboxCreateRequest, fallback: string): string {
  return request.snapshot ?? request.environment ?? fallback;
}

/** v2 filesystem calls take absolute sandbox paths. */
export function daytonaSandboxPath(path: string): string {
  return path.startsWith("/") ? path : posix.join(BOX_WORKSPACE_DIR, path);
}

export function daytonaPublicMetadata(labels: Readonly<Record<string, string>> | undefined): Record<string, string> {
  if (labels === undefined) return {};
  const { [CODE_TOOLBOX_LANGUAGE_LABEL]: _language, name: _name, ...metadata } = labels;
  return metadata;
}

const STATUS_BY_STATE: Readonly<Record<string, AgentEnvironmentStatus>> = {
  started: "running",
  stopped: "stopped",
  paused: "stopped",
  error: "failed",
  destroyed: "expired",
  destroying: "expired",
  queued: "pending",
};

const TRANSITION_STATES = new Set(["creating", "starting", "stopping", "pausing"]);

export function daytonaStatus(state: string | undefined): AgentEnvironmentStatus {
  if (state === undefined) return "unknown";
  return STATUS_BY_STATE[state] ?? (TRANSITION_STATES.has(state) ? "provisioning" : "unknown");
}

export function leftoverSandboxId(error: unknown): string | undefined {
  const id = (error as { sandboxId?: unknown } | null)?.sandboxId;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

export function isCreateRetryable(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "SandboxCreateRequestTimeoutError" || name === "SandboxCreateConnectionError";
}

export function typedDaytonaError(operation: string, error: unknown): EnvironmentProviderError {
  if (error instanceof EnvironmentProviderError) return error;
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  const name = (error as { name?: unknown } | null)?.name;
  const code = status === 410 ? "not_found" : typeof status === "number"
    ? environmentProviderErrorCodeForStatus(status)
    : name === "DaytonaNotFoundError" || name === "NotFoundError" || name === "GoneError" || name === "DaytonaGoneError" ? "not_found"
      : name === "DaytonaAuthenticationError" || name === "AuthenticationError" || name === "ForbiddenError" || name === "DaytonaForbiddenError" ? "auth_failed"
        : name === "DaytonaTimeoutError" || name === "RequestTimeoutError" || name === "ClientTimeoutError" || name === "SandboxCreateRequestTimeoutError" ? "timeout"
          : name === "CreateTtlOutOfRangeError" ? "invalid_input"
            : operation === "create" ? "provision_failed" : "transport";
  const message = error instanceof Error ? error.message : String(error);
  const capHint = name === "CreateTtlOutOfRangeError"
    ? ` Daytona Cloud caps a sandbox lifetime at ${DEFAULT_LIFETIME_CAP_SECONDS} s unless the organization allows more.`
    : "";
  return new EnvironmentProviderError(code, `daytona ${operation}: ${message}${capHint}`, {
    provider: "daytona",
    cause: error,
    ...(typeof status === "number" ? { status } : {}),
  });
}
