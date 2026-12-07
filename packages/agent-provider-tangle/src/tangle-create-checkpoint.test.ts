/**
 * Create from a workspace checkpoint.
 *
 * A director whose sandbox was deleted used to continue in an empty box: the runtime composed
 * its task from the coordinator, but the files it wrote were gone (discovery-lab Autopsy A,
 * `autopsy-a-after-20260924b`). A Tangle checkpoint is a Sandbox snapshot, which outlives its
 * box, so create restores it into the new box and carries the new box's own configuration.
 */

import type { CreateSandboxOptions } from "@tangle-network/sandbox";
import type { CreateAgentEnvironmentInput, WorkspaceCheckpointRef } from "@tangle-network/agent-interface";
import { describe, expect, it } from "vitest";
import { createTangleProvider, type SandboxInstanceLike } from "./index.js";
import { NATIVE_RESUME_CHECKPOINT_METADATA_KEY } from "./tangle-create-options.js";
import { promptOptionsFromTurnInput } from "./tangle-prompt.js";

const digest = (fill: string) => `sha256:${fill.repeat(64)}` as const;

function checkpoint(provider = "tangle-sandbox"): WorkspaceCheckpointRef {
  return {
    checkpointId: "snap-1898a9bf44f5",
    provider,
    source: {
      runId: "run-1",
      provider,
      environmentId: "sandbox-lost-box",
      sessionId: "session-1",
      executionId: "execution-1",
      requestDigest: digest("a"),
    },
    idempotencyKey: "checkpoint-key-1",
    requestDigest: digest("b"),
    createdAt: "2026-09-24T14:10:35.000Z",
  };
}

function capturingProvider(
  mapCreateInput?: (input: CreateAgentEnvironmentInput) => CreateSandboxOptions,
  options?: {
    hashes?: Record<string, string>;
    onDelete?: () => void;
  },
) {
  const creates: CreateSandboxOptions[] = [];
  const spawns: Array<{ executable: string; args: readonly string[]; stdin?: string; cwd?: string }> = [];
  const deleted: { count: number } = { count: 0 };
  const hashes = options?.hashes ?? {};
  const box: SandboxInstanceLike = {
    id: "sandbox-replacement",
    status: "running",
    async *streamPrompt() {},
    createReceipt: () => ({ outcome: "created", idempotencyKeyApplied: true }),
    delete: async () => {
      deleted.count += 1;
      options?.onDelete?.();
    },
    process: {
      list: async () => [],
      get: async () => null,
      async spawnExact(executable, args, spawnOptions) {
        spawns.push({
          executable,
          args,
          ...(spawnOptions?.stdin === undefined ? {} : { stdin: spawnOptions.stdin }),
          ...(spawnOptions?.cwd === undefined ? {} : { cwd: spawnOptions.cwd }),
        });
        const pathArg = args.includes("--") ? args[args.indexOf("--") + 1] : undefined;
        const checking = args[0] === "-c";
        let exitCode = 0;
        let stdout = "";
        if (checking) {
          for (const line of (spawnOptions?.stdin ?? "").split("\n").filter(Boolean)) {
            const hex = line.slice(0, 64);
            const path = line.slice(66);
            if (hashes[path] !== hex) exitCode = 1;
          }
        } else if (pathArg !== undefined) {
          const hex = hashes[pathArg];
          if (hex === undefined) exitCode = 1;
          else stdout = `${hex}  ${pathArg}\n`;
        }
        return {
          pid: spawns.length,
          status: async () => ({ pid: spawns.length, running: true, exitCode: -1 }),
          wait: async () => exitCode,
          kill: async () => undefined,
          async *stdout() {
            if (stdout) yield stdout;
          },
          async *stderr() {},
        };
      },
    },
  };
  const provider = createTangleProvider({
    client: {
      create: async (createOptions?: CreateSandboxOptions) => {
        creates.push(createOptions ?? {});
        return box;
      },
    },
    ...(mapCreateInput === undefined ? {} : { mapCreateInput }),
  });
  return { provider, creates, spawns, deleted };
}

describe("Tangle create from a workspace checkpoint", () => {
  it("states the capability", async () => {
    const { provider } = capturingProvider();
    const create = (await provider.capabilities()).create;
    expect(create?.workspaceCheckpoint).toBe(true);
    expect(create?.workspaceCheckpointVerify).toBe(true);
  });

  it("restores the snapshot by its id and source box, with this create's own environment", async () => {
    const { provider, creates } = capturingProvider();

    await provider.create({
      profile: { name: "director" },
      workspace: { checkpoint: checkpoint() },
      env: { RUN: "continued" },
    });

    expect(creates).toHaveLength(1);
    expect(creates[0]?.fromSnapshot).toBe("snap-1898a9bf44f5");
    expect(creates[0]?.fromSandboxId).toBe("sandbox-lost-box");
    expect(creates[0]?.env).toEqual({ RUN: "continued" });
    expect(creates[0]?.metadata?.[NATIVE_RESUME_CHECKPOINT_METADATA_KEY]).toBe(checkpoint().checkpointId);
  });

  it("does not let a caller claim a restored checkpoint in metadata", async () => {
    const { provider, creates } = capturingProvider();
    await expect(provider.create({
      profile: { name: "director" },
      metadata: { [NATIVE_RESUME_CHECKPOINT_METADATA_KEY]: checkpoint().checkpointId },
    })).rejects.toThrow(/owns the native resume checkpoint metadata/);
    expect(creates).toHaveLength(0);
  });

  it("carries the exact native resume coordinate to Sandbox prompt options", () => {
    const nativeResume = {
      harness: "claude-code" as const,
      nativeSessionId: "native-session-1",
      sourceCheckpointId: checkpoint().checkpointId,
    };
    expect(promptOptionsFromTurnInput(
      { prompt: "Continue", nativeResume },
      { provider: "tangle-sandbox", environmentId: "sandbox-replacement" },
    )).toMatchObject({ nativeResume });
  });

  it("sends no restore fields without a checkpoint", async () => {
    const { provider, creates } = capturingProvider();

    await provider.create({ profile: { name: "director" } });

    expect(creates[0]?.fromSnapshot).toBeUndefined();
    expect(creates[0]?.fromSandboxId).toBeUndefined();
  });

  it("refuses a checkpoint another provider took, before any create", async () => {
    const { provider, creates } = capturingProvider();

    await expect(
      provider.create({ profile: { name: "director" }, workspace: { checkpoint: checkpoint("other") } }),
    ).rejects.toThrow(/taken by provider "other"/);
    expect(creates).toHaveLength(0);
  });

  it("refuses a mapper that drops the restore, so an empty box never passes as a restored one", async () => {
    const { provider, creates } = capturingProvider(() => ({ backend: { type: "opencode" } }) as CreateSandboxOptions);

    await expect(
      provider.create({ profile: { name: "director" }, workspace: { checkpoint: checkpoint() } }),
    ).rejects.toThrow(/must preserve the workspace checkpoint/);
    expect(creates).toHaveLength(0);
  });

  it("refuses a mapper that restores a snapshot the input did not name", async () => {
    const { provider, creates } = capturingProvider(
      () => ({ backend: { type: "opencode" }, fromSnapshot: "snap-other", fromSandboxId: "sandbox-other" }) as CreateSandboxOptions,
    );

    await expect(provider.create({ profile: { name: "director" } })).rejects.toThrow(/did not name/);
    expect(creates).toHaveLength(0);
  });

  it("refuses a checkpoint together with a repository clone", async () => {
    const { provider, creates } = capturingProvider();

    await expect(
      provider.create({
        profile: { name: "director" },
        workspace: { checkpoint: checkpoint(), repoUrl: "https://example.com/repo.git" },
      }),
    ).rejects.toThrow(/both a checkpoint and a repository/);
    expect(creates).toHaveLength(0);
  });

  it("runs sha256sum -c after restore when checkpointVerify matches", async () => {
    const want = "a".repeat(64);
    const { provider, spawns } = capturingProvider(undefined, {
      hashes: { "seed/probe.bin": want },
    });

    await provider.create({
      profile: { name: "director" },
      workspace: {
        checkpoint: checkpoint(),
        checkpointVerify: [{ path: "seed/probe.bin", sha256: `sha256:${want}` }],
      },
    });

    expect(spawns[0]).toMatchObject({
      executable: "sha256sum",
      args: ["-c", "--strict"],
      stdin: `${want}  seed/probe.bin\n`,
    });
  });

  it("fails create with a named digest mismatch and retires the box", async () => {
    const want = "a".repeat(64);
    const got = "b".repeat(64);
    const { provider, creates, deleted } = capturingProvider(undefined, {
      hashes: { "seed/probe.bin": got },
    });

    await expect(
      provider.create({
        profile: { name: "director" },
        workspace: {
          checkpoint: checkpoint(),
          checkpointVerify: [{ path: "seed/probe.bin", sha256: `sha256:${want}` }],
        },
      }),
    ).rejects.toThrow(
      `workspace checkpoint verify: seed/probe.bin sha256 ${got} != sha256:${want}`,
    );
    expect(creates).toHaveLength(1);
    expect(deleted.count).toBe(1);
  });

  it("fails create when a verify path is missing and retires the box", async () => {
    const want = "a".repeat(64);
    const { provider, deleted } = capturingProvider(undefined, { hashes: {} });

    await expect(
      provider.create({
        profile: { name: "director" },
        workspace: {
          checkpoint: checkpoint(),
          checkpointVerify: [{ path: "seed/missing.bin", sha256: `sha256:${want}` }],
        },
      }),
    ).rejects.toThrow(/workspace checkpoint verify: seed\/missing\.bin missing or unreadable/);
    expect(deleted.count).toBe(1);
  });
});
