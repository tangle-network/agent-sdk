import { posix } from "node:path";
import { Daytona } from "@daytona/sdk";
import type { Sandbox } from "@daytona/sdk/v2";

import {
  BOX_TEMPLATE_NAME,
  BRIDGE_RUN_TAG,
  checkpointSnapshotName,
  createBridgeSandboxProvider,
  envFileLaunch,
  markedExec,
  untilAborted,
  type BridgeSandbox,
  type BridgeSandboxProviderOptions,
  type BridgeSandboxVendor,
} from "@tangle-network/agent-provider-cli-bridge/sandbox";
import { shellQuote } from "@tangle-network/agent-core/node";
import {
  EnvironmentProviderError,
  environmentProviderErrorCodeForStatus,
  type AgentEnvironmentProvider,
  type AgentEnvironmentStatus,
  type ExecResult,
} from "@tangle-network/agent-interface/environment-provider";

/** Daytona's default cap on a sandbox lifetime, and the token lifetime when a sandbox reports none. */
const DEFAULT_MAX_LIFETIME_SECONDS = 86_400;
const READY_TIMEOUT_SECONDS = 600;

export interface DaytonaProviderOptions extends Omit<BridgeSandboxProviderOptions, "vendor"> {
  /** Defaults to the SDK's own reading of `DAYTONA_API_KEY`. */
  apiKey?: string;
  /** Daytona region for new sandboxes. Defaults to the project's. */
  target?: string;
  /** Box image used when `workspace.environment` names none. */
  snapshot?: string;
}

/** A provider whose environments are Daytona sandboxes running CLI Bridge from the box image. */
export function createDaytonaProvider(options: DaytonaProviderOptions): AgentEnvironmentProvider {
  const { apiKey, target, snapshot, ...bridge } = options;
  return createBridgeSandboxProvider({ ...bridge, vendor: daytonaVendor({ apiKey, target, snapshot }) });
}

function daytonaVendor(config: Pick<DaytonaProviderOptions, "apiKey" | "target" | "snapshot">): BridgeSandboxVendor {
  let client: Daytona["v2"] | undefined;
  // The SDK constructor throws without a credential, so refusals and capabilities never need one.
  const daytona = (): Daytona["v2"] =>
    (client ??= new Daytona({
      ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
    }).v2);
  return {
    name: "daytona",
    support: { environment: true, image: false, resources: false, egress: ["open", "strict", "blocked"] },
    // A checkpoint is a filesystem image of the running sandbox; `create(name)` boots a new one from it.
    snapshots: {
      async create(sandboxId, options) {
        options?.signal?.throwIfAborted();
        const name = checkpointSnapshotName(options?.name);
        await vendorCall("snapshot", async () => {
          const source = await daytona().get(sandboxId);
          const captured = await source.captureImage({ name });
          // Without a budget this wait ends after one hold, whatever state the image reached.
          // When the budget runs out it throws without the image, so read the state once more.
          const image = await daytona().images.get(captured.id, { wait: "ready", timeoutSeconds: READY_TIMEOUT_SECONDS })
            .catch((error: unknown) => {
              if (!(error instanceof Error) || error.name !== "RequestTimeoutError") throw error;
              return daytona().images.get(captured.id);
            });
          if (image.status !== "ready") {
            throw new EnvironmentProviderError("provision_failed", `daytona snapshot: image ${name} is ${image.status}${image.error === undefined ? "" : `: ${image.error}`}`, { provider: "daytona" });
          }
        });
        return { id: name };
      },
    },
    async create(request) {
      request.signal?.throwIfAborted();
      const image = request.snapshot ?? request.environment ?? config.snapshot ?? BOX_TEMPLATE_NAME;
      const pending = vendorCall("create", async () => {
        const requested = async (): Promise<Sandbox> => {
          try {
            return await daytona().create(image, {
              user: "node",
              ...(request.name === undefined ? {} : { name: request.name }),
              ...(config.target === undefined ? {} : { region: config.target }),
              labels: { ...request.metadata },
              env: request.env,
              // The lifetime deletes the sandbox on the wall clock. v2's default is 300 seconds, so it is always set.
              lifecyclePolicy: { timeoutSeconds: Math.ceil(request.lifetimeMs / 1000), onTimeout: "delete", idleExpirySeconds: -1 },
              ...(request.egress?.mode === "blocked" ? { networkPolicy: { blockAll: true } } : {}),
              ...(request.egress?.mode === "strict" ? { networkPolicy: { blockAll: true, allowDomains: [...request.egress.allowDomains] } } : {}),
            });
          } catch (error) {
            // A create that fails after it was accepted names the sandbox it leaves behind.
            const leftover = (error as { sandboxId?: unknown }).sandboxId;
            if (typeof leftover === "string") await daytona().get(leftover).then((left) => left.delete()).catch(() => undefined);
            throw error;
          }
        };
        const sandbox = await requested();
        try {
          // v2 `create` returns after its wait budget whatever state the sandbox reached.
          await sandbox.wait({ until: "started", timeoutSeconds: READY_TIMEOUT_SECONDS });
        } catch (error) {
          await sandbox.delete().catch(() => undefined);
          throw error;
        }
        return sandbox;
      });
      return daytonaSandbox(await untilAborted(pending, request.signal, (late) => late.delete()));
    },
    async connect(id) {
      try {
        return daytonaSandbox(await vendorCall("get", () => daytona().get(id)));
      } catch (error) {
        if (error instanceof EnvironmentProviderError && error.code === "not_found") return null;
        throw error;
      }
    },
    async list(query) {
      const out: Array<{ id: string; status: AgentEnvironmentStatus; name?: string; metadata: Record<string, string> }> = [];
      try {
        // `iter` reads the current records; v2's filtered search is eventually consistent, so filter here.
        for await (const sandbox of daytona().iter()) {
          const labels = sandbox.labels ?? {};
          if (labels[BRIDGE_RUN_TAG] === undefined) continue;
          if (query.name !== undefined && sandbox.name !== query.name) continue;
          if (Object.entries(query.metadata ?? {}).some(([key, value]) => labels[key] !== value)) continue;
          out.push({ id: sandbox.id, status: daytonaStatus(sandbox.state), ...(sandbox.name === undefined ? {} : { name: sandbox.name }), metadata: { ...labels } });
        }
      } catch (error) {
        throw typedError("list", error);
      }
      return out;
    },
  };
}

function daytonaSandbox(sandbox: Sandbox): BridgeSandbox {
  const run = async (command: string, signal?: AbortSignal): Promise<ExecResult> => {
    const result = await vendorCall("exec", () => sandbox.process.run(command, signal === undefined ? {} : { signal }));
    return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr };
  };
  const mustRun = async (command: string, what: string): Promise<void> => {
    const result = await run(command);
    if (result.exitCode !== 0) throw new EnvironmentProviderError("transport", `${what} failed (exit ${result.exitCode}): ${`${result.stdout}${result.stderr}`.trim().slice(0, 300)}`, { provider: "daytona" });
  };
  return {
    id: sandbox.id,
    ...(sandbox.region === undefined ? {} : { region: sandbox.region }),
    exec: (command, options) => markedExec(command, options, "daytona", (script, signal) => untilAborted(run(script, signal), signal)),
    async spawn(command, options) {
      const launch = envFileLaunch(command, options);
      try {
        await mustRun(launch.prepare, "creating the Bridge env directory");
        await vendorCall("spawn", () => sandbox.fs.writeText(launch.file, launch.content));
        // No execution deadline: the Bridge serves turns until the sandbox is deleted.
        await vendorCall("spawn", () => sandbox.process.start(launch.launch));
      } catch (error) {
        await run(launch.cleanup).catch(() => undefined);
        throw error;
      }
    },
    async read(path, options) {
      return untilAborted(vendorCall("read", () => sandbox.fs.readText(path)), options?.signal);
    },
    async write(path, content, options) {
      await untilAborted(mustRun(`mkdir -p ${shellQuote(posix.dirname(path))}`, `creating the parent of ${path}`), options?.signal);
      await untilAborted(vendorCall("write", () => sandbox.fs.writeText(path, content)), options?.signal);
    },
    async endpoint(port) {
      // A v2 preview header token is short-lived; a signed link lasts as long as the sandbox can.
      const expiresInSeconds = sandbox.lifecyclePolicy?.timeoutSeconds ?? DEFAULT_MAX_LIFETIME_SECONDS;
      const link = await vendorCall("endpoint", () => sandbox.ports.signedPreviewLink(port, { expiresInSeconds }));
      return { url: link.url, headers: {} };
    },
    async status(options) {
      try {
        await untilAborted(vendorCall("status", () => sandbox.refreshData()), options?.signal);
        return daytonaStatus(sandbox.state);
      } catch (error) {
        if (error instanceof EnvironmentProviderError && error.code === "not_found") return "expired";
        throw error;
      }
    },
    async destroy() {
      try {
        await vendorCall("destroy", () => sandbox.delete());
      } catch (error) {
        if (!(error instanceof EnvironmentProviderError && error.code === "not_found")) throw error;
      }
    },
  };
}

async function vendorCall<T>(operation: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw typedError(operation, error);
  }
}

function typedError(operation: string, error: unknown): EnvironmentProviderError {
  if (error instanceof EnvironmentProviderError) return error;
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  const name = (error as { name?: unknown } | null)?.name;
  // 410 is Daytona's answer for a sandbox that existed and is permanently gone.
  const code = status === 410 ? "not_found" : typeof status === "number"
    ? environmentProviderErrorCodeForStatus(status)
    : name === "NotFoundError" ? "not_found"
      : name === "AuthenticationError" ? "auth_failed"
        : name === "RequestTimeoutError" || name === "ClientTimeoutError" ? "timeout"
          : operation === "create" ? "provision_failed" : "transport";
  const message = error instanceof Error ? error.message : String(error);
  return new EnvironmentProviderError(code, `daytona ${operation}: ${message}`, {
    provider: "daytona",
    cause: error,
    ...(typeof status === "number" ? { status } : {}),
  });
}

const STATUS_BY_STATE: Readonly<Record<string, AgentEnvironmentStatus>> = {
  queued: "pending", creating: "provisioning", starting: "provisioning", pausing: "provisioning", stopping: "provisioning",
  started: "running", stopped: "stopped", paused: "stopped", error: "failed", destroying: "expired", destroyed: "expired",
};

function daytonaStatus(state: string | undefined): AgentEnvironmentStatus {
  return (state === undefined ? undefined : STATUS_BY_STATE[state]) ?? "unknown";
}
