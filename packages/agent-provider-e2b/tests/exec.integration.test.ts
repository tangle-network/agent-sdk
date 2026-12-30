import * as e2b from "e2b";
import { afterEach, expect, it, vi } from "vitest";
import { e2bVendor } from "../src/index.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function connect(run: () => Promise<unknown>) {
  const vendorSandbox = { sandboxId: "test", commands: { run } };
  vi.spyOn(e2b.Sandbox, "connect").mockResolvedValue(vendorSandbox as unknown as e2b.Sandbox);
  const sandbox = await e2bVendor().connect("test");
  if (!sandbox) throw new Error("expected test sandbox");
  return sandbox;
}

it.each(["abort", "timeout"] as const)("handles %s while the process is starting", async (cause) => {
  vi.useFakeTimers();
  const handle = { wait: vi.fn(), kill: vi.fn().mockResolvedValue(true) };
  let finishStart!: (value: typeof handle) => void;
  const started = new Promise<typeof handle>((resolve) => { finishStart = resolve; });
  const run = vi.fn(() => started);
  const sandbox = await connect(run);
  const control = new AbortController();
  const rejected = vi.fn();
  const done = sandbox.exec("test", { signal: control.signal, timeoutMs: 50 }).catch(rejected);
  await vi.advanceTimersByTimeAsync(0);
  expect(run).toHaveBeenCalledOnce();
  if (cause === "abort") control.abort();
  await vi.advanceTimersByTimeAsync(cause === "abort" ? 0 : 50);
  expect(rejected).toHaveBeenCalledWith(expect.objectContaining(
    cause === "abort" ? { name: "AbortError" } : { code: "timeout", provider: "e2b" },
  ));
  finishStart(handle);
  await vi.advanceTimersByTimeAsync(0);
  await done;
  expect(handle.kill).toHaveBeenCalledTimes(1);
  expect(handle.wait).not.toHaveBeenCalled();
});

it.each(["default", "another command exit"])("kills the running handle on cancellation (%s)", async (reason) => {
  const control = new AbortController();
  const kill = vi.fn().mockResolvedValue(true);
  let waiting!: () => void;
  const entered = new Promise<void>((resolve) => { waiting = resolve; });
  const wait = () => { waiting(); return new Promise<never>(() => {}); };
  const sandbox = await connect(async () => ({ wait, kill }));
  const done = sandbox.exec("test", { signal: control.signal });
  await entered;
  const otherExit = Object.assign(Object.create(e2b.CommandExitError.prototype), {
    exitCode: 7, stdout: "other output", stderr: "other diagnostic",
  });
  control.abort(reason === "default" ? undefined : otherExit);
  await expect(done).rejects.toMatchObject({ name: "AbortError" });
  expect(kill).toHaveBeenCalledTimes(1);
});

it.each([0, 7])("retains both output streams on exit %i", async (exitCode) => {
  const result = { exitCode, stdout: "output", stderr: "diagnostic" };
  const kill = vi.fn();
  const wait = async () => {
    if (exitCode) throw Object.assign(Object.create(e2b.CommandExitError.prototype), result);
    return result;
  };
  const sandbox = await connect(async () => ({ wait, kill }));
  await expect(sandbox.exec("test")).resolves.toEqual(result);
  expect(kill).not.toHaveBeenCalled();
});
