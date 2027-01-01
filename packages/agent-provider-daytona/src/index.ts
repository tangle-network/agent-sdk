import { randomUUID } from "node:crypto";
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
  type AgentEnvironmentProvider,
  type AgentEnvironmentStatus,
  type ExecResult,
} from "@tangle-network/agent-interface/environment-provider";
import {
  CREATE_WAIT_SECONDS,
  SNAPSHOT_WAIT_SECONDS,
  daytonaCreateOptions,
  daytonaImageRef,
  daytonaPublicMetadata,
  daytonaSandboxPath,
  daytonaStatus,
  isCreateRetryable,
  leftoverSandboxId,
  typedDaytonaError,
} from "./mapping.js";

export interface DaytonaProviderOptions extends Omit<BridgeSandboxProviderOptions, "vendor"> {
  /** Defaults to the SDK's own reading of `DAYTONA_API_KEY`. */
  apiKey?: string;
  /**
   * v2 API endpoint. SDK 2.x has no constructor `apiUrl`; this sets
   * `DAYTONA_V2_API_URL` for the process before the client is built.
   * `DAYTONA_API_URL` is ignored by SDK 2.x.
   */
  apiUrl?: string;
  /** Region selector for v2 create and search. The 0.x `target` field is v0-only. */
  target?: string;
  /** Box image used when `workspace.environment` names none. v0 snapshots become v2 images. */
  snapshot?: string;
}

/** A provider whose environments are Daytona sandboxes running CLI Bridge from the box image. */
export function createDaytonaProvider(options: DaytonaProviderOptions): AgentEnvironmentProvider {
  const { apiKey, apiUrl, target, snapshot, ...bridge } = options;
  return createBridgeSandboxProvider({ ...bridge, vendor: daytonaVendor({ apiKey, apiUrl, target, snapshot }) });
}

export function daytonaVendor(config: Pick<DaytonaProviderOptions, "apiKey" | "apiUrl" | "target" | "snapshot">): BridgeSandboxVendor {
  let client: Daytona | undefined;
  const daytona = (): Daytona => {
    if (client !== undefined) return client;
    if (config.apiUrl !== undefined) process.env.DAYTONA_V2_API_URL = config.apiUrl;
    client = new Daytona({
      ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
    });
    return client;
  };
  const fallbackImage = config.snapshot ?? BOX_TEMPLATE_NAME;
  return {
    name: "daytona",
    support: { environment: true, image: false, resources: false, egress: ["open", "strict", "blocked"] },
    // A v0 filesystem snapshot is a v2 image: capture the disk, then boot a new sandbox from that image.
    snapshots: {
      async create(sandboxId, options) {
        options?.signal?.throwIfAborted();
        const name = checkpointSnapshotName(options?.name);
        const image = await vendorCall("snapshot", async () => {
          const source = await daytona().v2.get(sandboxId);
          const captured = await source.captureImage({ name });
          const ready = await daytona().v2.images.get(captured.id, { wait: "ready", timeoutSeconds: SNAPSHOT_WAIT_SECONDS });
          if (ready.status !== "ready") {
            throw new EnvironmentProviderError("provision_failed", `daytona snapshot: image ${ready.id} is ${ready.status}${ready.error === undefined ? "" : `: ${ready.error}`}`, { provider: "daytona" });
          }
          return ready;
        });
        return { id: image.name ?? image.id, ...(image.createdAt === undefined ? {} : { createdAt: image.createdAt }) };
      },
    },
    async create(request) {
      request.signal?.throwIfAborted();
      const pending = vendorCall("create", async () => {
        const image = daytonaImageRef(request, fallbackImage);
        const options = daytonaCreateOptions(request, {
          idempotencyKey: randomUUID(),
          ...(config.target === undefined ? {} : { region: config.target }),
        });
        try {
          return await createStartedSandbox(daytona(), image, options);
        } catch (error) {
          if (isCreateRetryable(error)) {
            try {
              return await createStartedSandbox(daytona(), image, options);
            } catch (retryError) {
              await deleteLeftover(daytona(), retryError);
              throw retryError;
            }
          }
          await deleteLeftover(daytona(), error);
          throw error;
        }
      });
      return daytonaSandbox(await untilAborted(pending, request.signal, (late) => late.delete({ timeoutSeconds: 60 })));
    },
    async connect(id) {
      try {
        return daytonaSandbox(await vendorCall("get", () => daytona().v2.get(id)));
      } catch (error) {
        if (error instanceof EnvironmentProviderError && error.code === "not_found") return null;
        throw error;
      }
    },
    async list(query) {
      const out: Array<{ id: string; status: AgentEnvironmentStatus; name?: string; metadata: Record<string, string> }> = [];
      try {
        const listed = daytona().v2.searchIter({
          ...(query.metadata === undefined ? {} : { labels: query.metadata }),
          ...(config.target === undefined ? {} : { region: config.target }),
        });
        for await (const sandbox of listed) {
          if (sandbox.labels === undefined) await sandbox.refreshData();
          const labels = sandbox.labels ?? {};
          if (labels[BRIDGE_RUN_TAG] === undefined) continue;
          if (query.name !== undefined && sandbox.name !== query.name) continue;
          const metadata = daytonaPublicMetadata(labels);
          out.push({
            id: sandbox.id,
            status: daytonaStatus(sandbox.state),
            ...(sandbox.name === undefined ? {} : { name: sandbox.name }),
            metadata,
          });
        }
      } catch (error) {
        throw typedDaytonaError("list", error);
      }
      return out;
    },
  };
}

async function createStartedSandbox(
  client: Daytona,
  image: string,
  options: ReturnType<typeof daytonaCreateOptions>,
): Promise<Sandbox> {
  const sandbox = await client.v2.create(image, options);
  if (sandbox.state === "started") return sandbox;
  try {
    await sandbox.wait({ until: "started", timeoutSeconds: CREATE_WAIT_SECONDS });
    return sandbox;
  } catch (error) {
    await sandbox.delete({ timeoutSeconds: 60 }).catch(() => undefined);
    throw error;
  }
}

async function deleteLeftover(client: Daytona, error: unknown): Promise<void> {
  const leftover = leftoverSandboxId(error);
  if (leftover === undefined) return;
  await client.v2.get(leftover).then((sandbox) => sandbox.delete({ timeoutSeconds: 60 })).catch(() => undefined);
}

function daytonaSandbox(sandbox: Sandbox): BridgeSandbox {
  const run = async (command: string): Promise<ExecResult> => {
    const result = await vendorCall("exec", () => sandbox.process.run(command, { executionTimeoutSeconds: 60 }));
    return { exitCode: result.exitCode ?? 1, stdout: result.stdout || result.output, stderr: result.stderr };
  };
  const mustRun = async (command: string, what: string): Promise<void> => {
    const result = await run(command);
    if (result.exitCode !== 0) throw new EnvironmentProviderError("transport", `${what} failed (exit ${result.exitCode}): ${result.stdout.trim().slice(0, 300)}`, { provider: "daytona" });
  };
  return {
    id: sandbox.id,
    ...(sandbox.region === undefined ? {} : { region: sandbox.region }),
    exec: (command, options) => markedExec(command, options, "daytona", async (script, signal) => {
      const session = await untilAborted(vendorCall("exec", () => sandbox.process.createSession({ name: `exec-${randomUUID()}` })), signal);
      try {
        const response = await untilAborted(vendorCall("exec", () => session.run(script, { signal })), signal);
        return { exitCode: response.exitCode ?? 1, stdout: response.stdout ?? "", stderr: response.stderr ?? "" };
      } finally {
        await session.delete().catch(() => undefined);
      }
    }),
    async spawn(command, options) {
      const launch = envFileLaunch(command, options);
      const session = await vendorCall("spawn", () => sandbox.process.createSession({ name: `bridge-${randomUUID()}` }));
      try {
        await mustRun(launch.prepare, "creating the Bridge env directory");
        await vendorCall("spawn", () => sandbox.fs.writeBytes(launch.file, Buffer.from(launch.content)));
        await vendorCall("spawn", () => session.start(launch.launch));
      } catch (error) {
        await session.delete().catch(() => undefined);
        await run(launch.cleanup).catch(() => undefined);
        throw error;
      }
    },
    async read(path, options) {
      const content = await untilAborted(vendorCall("read", () => sandbox.fs.readBytes(daytonaSandboxPath(path))), options?.signal);
      return Buffer.from(content).toString("utf8");
    },
    async write(path, content, options) {
      const absolute = daytonaSandboxPath(path);
      await untilAborted(mustRun(`mkdir -p ${shellQuote(posix.dirname(absolute))}`, `creating the parent of ${absolute}`), options?.signal);
      await untilAborted(vendorCall("write", () => sandbox.fs.writeBytes(absolute, Buffer.from(content, "utf8"))), options?.signal);
    },
    async endpoint(port) {
      const link = await vendorCall("endpoint", () => sandbox.ports.previewLink(port));
      return { url: link.url, headers: { "X-Daytona-Preview-Token": link.token } };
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
        await vendorCall("destroy", () => sandbox.delete({ timeoutSeconds: 60 }));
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
    throw typedDaytonaError(operation, error);
  }
}
