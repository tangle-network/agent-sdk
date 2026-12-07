/**
 * After a workspace checkpoint restore, check listed paths' sha256 digests before create
 * returns (agent-sdk#787). Uses the box's sha256sum; a mismatch or missing path fails create
 * with a named error so the caller's cleanup path retires the box.
 */

import type { WorkspaceCheckpointVerifyEntry } from "@tangle-network/agent-interface";
import type { SandboxInstanceLike, SandboxProcessLike } from "./tangle-types.js";
import { awaitWithSignal } from "./tangle-contract-safety.js";

async function collectText(chunks: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of chunks) text += chunk;
  return text;
}

async function settleProcess(handle: SandboxProcessLike): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  const [stdout, stderr, exitCode] = await Promise.all([
    collectText(handle.stdout()),
    collectText(handle.stderr()),
    handle.wait(),
  ]);
  return { exitCode, stdout, stderr };
}

async function hashWorkspacePath(
  spawnExact: NonNullable<NonNullable<SandboxInstanceLike["process"]>["spawnExact"]>,
  path: string,
  options: { cwd?: string; signal?: AbortSignal },
): Promise<string | undefined> {
  const handle = await spawnExact("sha256sum", ["--", path], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const { exitCode, stdout } = await settleProcess(handle);
  if (exitCode !== 0) return undefined;
  const hex = stdout.trim().split(/\s+/)[0];
  return /^[0-9a-f]{64}$/.test(hex ?? "") ? hex : undefined;
}

/**
 * Run one `sha256sum -c --strict` over the verify list, then name any mismatch with the
 * computed digest so callers can tell a wrong restore from a missing path.
 */
export async function verifyWorkspaceCheckpointDigests(
  box: SandboxInstanceLike,
  entries: readonly WorkspaceCheckpointVerifyEntry[],
  options: { cwd?: string; signal?: AbortSignal } = {},
): Promise<void> {
  const spawnExact = box.process?.spawnExact;
  if (spawnExact === undefined) {
    throw new Error("Tangle workspace checkpoint verify requires exact process spawn on the sandbox");
  }
  options.signal?.throwIfAborted();
  const checksumText = `${entries
    .map((entry) => `${entry.sha256.slice("sha256:".length)}  ${entry.path}`)
    .join("\n")}\n`;
  const checkHandle = await awaitWithSignal(
    spawnExact("sha256sum", ["-c", "--strict"], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      stdin: checksumText,
      ...(options.signal ? { signal: options.signal } : {}),
    }),
    options.signal,
  );
  options.signal?.throwIfAborted();
  const { exitCode } = await settleProcess(checkHandle);
  if (exitCode === 0) return;

  for (const entry of entries) {
    options.signal?.throwIfAborted();
    const got = await hashWorkspacePath(spawnExact, entry.path, options);
    const want = entry.sha256.slice("sha256:".length);
    if (got === undefined) {
      throw new Error(`workspace checkpoint verify: ${entry.path} missing or unreadable`);
    }
    if (got !== want) {
      throw new Error(`workspace checkpoint verify: ${entry.path} sha256 ${got} != ${entry.sha256}`);
    }
  }
  throw new Error("workspace checkpoint verify failed");
}
