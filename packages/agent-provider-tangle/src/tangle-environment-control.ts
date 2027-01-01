import { canonicalCandidateDigest, EnvironmentProviderError } from "@tangle-network/agent-interface";
import type {
  AgentEnvironment,
  AgentSessionRef,
  AgentTurnInput,
} from "@tangle-network/agent-interface/environment-provider";
import type {
  SandboxClientLike,
  SandboxInstanceLike,
  SandboxSessionLike,
} from "./tangle-types.js";
import {
  backendFromTurnInput,
  backendRequestIdentity,
} from "./tangle-prompt.js";
import { awaitWithSignal } from "./tangle-contract-safety.js";
import { assertOptionKeys } from "./tangle-environment-validation.js";
import { resumeSandbox } from "./tangle-readiness.js";

/** How often `sleep` reads a sandbox that is still stopping. */
const STOP_POLL_MS = 1_000;

/**
 * Stop the sandbox with its files kept, and resume it. Neither without both on the linked client, or
 * for a running sandbox whose files the platform does not name: no wake could prove them. A sandbox
 * that does not run keeps the pair, so that its wake can refuse.
 */
export function environmentSleep(
  box: SandboxInstanceLike,
  client: SandboxClientLike,
  readyTimeoutMs: number,
): Pick<AgentEnvironment, "sleep" | "wake"> {
  if (!box.stop || !box.resume) return {};
  if (!box.filesystemIncarnationId && box.status === "running") return {};
  return {
    async sleep(options) {
      assertOptionKeys(options, ["signal"], "Tangle sleep");
      options?.signal?.throwIfAborted();
      await awaitWithSignal(box.stop?.(options?.signal ? { signal: options.signal } : undefined), options?.signal);
      await awaitStopped(box, readyTimeoutMs, options?.signal);
      return { filesystemId: filesystemOf(box) };
    },
    async wake(options) {
      assertOptionKeys(options, ["filesystemId", "signal"], "Tangle wake");
      options.signal?.throwIfAborted();
      // The platform can have stopped or resumed it since this handle last read its status.
      await awaitWithSignal(box.refresh?.(options.signal), options.signal);
      // The caller's own name for the files: the platform names new ones as soon as a rebuild begins.
      const kept = options.filesystemId;
      // While it is being rebuilt, the platform may not say yet where its files come from.
      if (box.filesystemIncarnationReadiness !== "transitioning") filesSince(box, kept);
      await resumeSandbox(box, client, readyTimeoutMs, options.signal);
      return filesSince(box, kept);
    },
  };
}

/**
 * Wait until the computer has stopped. The platform answers a stop once it has accepted it: it then
 * reports `stopped` with the phase `suspending`, while the computer still runs and is billed. Without
 * a phase the status alone decides. One that is `moving` starts again on another host.
 */
async function awaitStopped(box: SandboxInstanceLike, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await awaitWithSignal(box.refresh?.(signal), signal);
    const phase = box.lifecycleState;
    const stopped = box.status === "stopped";
    if (stopped && (phase === undefined || phase === "suspended")) return;
    // Not `conflict`: nothing is known against the files, and the caller can ask again.
    if (!stopped || Date.now() >= deadline) {
      throw new EnvironmentProviderError(
        "transport",
        `Tangle sandbox ${box.id} did not confirm its stop: it is ${String(box.status)}${phase ? ` (${phase})` : ""}`,
      );
    }
    await awaitWithSignal(new Promise<void>((resolve) => { setTimeout(resolve, STOP_POLL_MS); }), signal);
  }
}

/** What the sandbox has of the files that `kept` names. */
function filesSince(box: SandboxInstanceLike, kept: string): { files: "same" | "restored"; filesystemId: string } {
  const found = filesystemOf(box);
  if (found === kept) return { files: "same", filesystemId: found };
  // A create from another sandbox's snapshot is `restored` as well, but that is the sandbox's first
  // name, which `kept` then is. A later one comes from the sandbox's own backup.
  if (box.filesystemIncarnationProvenance === "restored") return { files: "restored", filesystemId: found };
  throw new EnvironmentProviderError(
    "conflict",
    `Tangle sandbox ${box.id} does not have the files it was stopped with: it has ${found} ` +
      `(${box.filesystemIncarnationProvenance ?? "unknown"}), not ${kept}`,
  );
}

function filesystemOf(box: SandboxInstanceLike): string {
  if (box.filesystemIncarnationId) return box.filesystemIncarnationId;
  throw new EnvironmentProviderError(
    "conflict",
    `Tangle sandbox ${box.id} does not say which files it has, so nothing proves that it keeps them`,
  );
}

/** Concurrent owners join one successful destroy; a failed request remains retryable. */
export function environmentDestruction(box: SandboxInstanceLike, ephemeral = false) {
  let destruction: Promise<void> | undefined;
  return async (options?: { signal?: AbortSignal }): Promise<void> => {
    if (!box.delete) throw new Error("Tangle sandbox client cannot delete this environment");
    assertOptionKeys(options, ["signal"], "Tangle destroy");
    options?.signal?.throwIfAborted();
    destruction ??= awaitWithSignal(box.delete(ephemeral ? { ...options, until: "removed" } : options), options?.signal)
      .then((receipt) => {
        if (!ephemeral) return;
        const proof = receipt as { outcome?: unknown; removal?: unknown } | null | undefined;
        if (!proof || !["destroyed", "already_absent"].includes(String(proof.outcome)) || (proof.removal !== undefined && proof.removal !== "complete")) {
          throw new Error("Tangle ephemeral sandbox removal was not confirmed");
        }
      })
      .catch((error: unknown) => { destruction = undefined; throw error; });
    await awaitWithSignal(destruction, options?.signal);
    options?.signal?.throwIfAborted();
  };
}

export function sessionPromptRequestDigest(
  input: AgentTurnInput,
  provider: string,
  environmentId: string,
  sessionId: string,
  options: { executionId?: string; nonce?: string } = {},
): `sha256:${string}` {
  const backend = backendRequestIdentity(
    backendFromTurnInput(input),
  );
  return canonicalCandidateDigest({
    provider,
    environmentId,
    sessionId,
    ...(options.executionId === undefined
      ? {}
      : { executionId: options.executionId }),
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
    ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
    ...(input.previousRun === undefined ? {} : { previousRun: input.previousRun }),
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(input.parts === undefined ? {} : { parts: input.parts }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    ...(input.detach === undefined ? {} : { detach: input.detach }),
    ...(input.context === undefined ? {} : { context: input.context }),
    ...(input.interactions === undefined
      ? {}
      : { interactions: input.interactions }),
    // Per-turn backend options select the model, the profile, and the seat the
    // turn runs on. Leaving them out of the identity would let a retry under
    // the same turn id reuse work that ran on other settings. The bearer
    // material inside them is excluded, so a token refresh does not conflict
    // with the run it continues.
    ...(backend === undefined ? {} : { backend }),
  });
}

export function hasReplayPayload(input: AgentTurnInput): boolean {
  return (
    input.previousRun !== undefined ||
    input.profile !== undefined ||
    input.prompt !== undefined ||
    input.parts !== undefined ||
    input.model !== undefined ||
    input.timeoutMs !== undefined ||
    input.turnId !== undefined ||
    input.detach !== undefined ||
    input.context !== undefined ||
    input.interactions !== undefined ||
    input.providerOptions !== undefined
  );
}

export async function interruptAfterAbort(
  box: SandboxInstanceLike,
  reference: AgentSessionRef,
): Promise<void> {
  const metadata = reference.metadata;
  // A duplicate dispatch receipt identifies work owned by another caller.
  // Only a receipt that proves this call admitted new work may be interrupted.
  if (metadata?.dispatched !== true || metadata.alreadyExisted === true) return;
  const executionId = reference.controlRef?.executionId;
  if (!box.session || executionId === undefined) return;
  await interruptExecutionAfterAbort(box, reference.id, executionId);
}

export async function interruptExecutionAfterAbort(
  source: SandboxInstanceLike | SandboxSessionLike,
  sessionId: string,
  executionId: string,
): Promise<void> {
  try {
    const target = "interrupt" in source
      ? source
      : source.session?.(sessionId);
    await target?.interrupt({ executionId });
  } catch {
    // The operation's abort remains the caller-visible result; cleanup is best effort.
  }
}
