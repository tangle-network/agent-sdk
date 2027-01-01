import type { BridgeSandboxVendor } from "@tangle-network/agent-provider-cli-bridge/sandbox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDaytonaProvider } from "../src/index.js";

const seen = vi.hoisted(() => ({ vendor: undefined as unknown, v2: {} as Record<string, unknown> }));

vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    get v2() {
      return seen.v2;
    }
  },
}));
vi.mock("@tangle-network/agent-provider-cli-bridge/sandbox", async (original) => ({
  ...(await original<object>()),
  createBridgeSandboxProvider: (options: { vendor: unknown }) => (seen.vendor = options.vendor),
}));

const vendor = (): BridgeSandboxVendor => {
  createDaytonaProvider({ router: { key: "k" }, apiKey: "key", target: "eu" });
  return seen.vendor as BridgeSandboxVendor;
};

const sandbox = (over: Record<string, unknown> = {}) => ({
  id: "sbx_1",
  state: "started",
  region: "eu",
  labels: {},
  lifecyclePolicy: { timeoutSeconds: 7200 },
  wait: vi.fn().mockResolvedValue(undefined),
  delete: vi.fn().mockResolvedValue(undefined),
  captureImage: vi.fn().mockResolvedValue({ id: "img_1" }),
  ports: { signedPreviewLink: vi.fn().mockResolvedValue({ url: "https://signed.example", token: "t" }) },
  process: { run: vi.fn().mockResolvedValue({ exitCode: 3, stdout: "out", stderr: "err" }), start: vi.fn() },
  ...over,
});

const request = { metadata: { "tangle-bridge-run": "r" }, env: { A: "1" }, lifetimeMs: 7_200_000 };

describe("Daytona v2 vendor", () => {
  beforeEach(() => {
    seen.v2 = {};
  });

  it("always sets a lifetime that deletes, no idle timeout, and waits for the start", async () => {
    const box = sandbox();
    const create = vi.fn().mockResolvedValue(box);
    seen.v2 = { create };
    await vendor().create({ ...request, egress: { mode: "strict", allowDomains: ["router.example"] } });
    expect(create).toHaveBeenCalledWith(expect.stringContaining("tangle-cli-bridge-box-"), {
      user: "node",
      region: "eu",
      labels: request.metadata,
      env: request.env,
      lifecyclePolicy: { timeoutSeconds: 7200, onTimeout: "delete", idleExpirySeconds: -1 },
      networkPolicy: { blockAll: true, allowDomains: ["router.example"] },
    });
    expect(box.wait).toHaveBeenCalledWith({ until: "started", timeoutSeconds: 600 });
  });

  it("deletes a sandbox that never starts", async () => {
    const box = sandbox({ wait: vi.fn().mockRejectedValue(new Error("boot failed")) });
    seen.v2 = { create: vi.fn().mockResolvedValue(box) };
    await expect(vendor().create(request)).rejects.toMatchObject({ code: "provision_failed" });
    expect(box.delete).toHaveBeenCalled();
  });

  it("deletes the sandbox a rejected create names", async () => {
    const left = sandbox();
    const get = vi.fn().mockResolvedValue(left);
    seen.v2 = { create: vi.fn().mockRejectedValue(Object.assign(new Error("queue timeout"), { sandboxId: "sbx_left" })), get };
    await expect(vendor().create(request)).rejects.toMatchObject({ code: "provision_failed" });
    expect(get).toHaveBeenCalledWith("sbx_left");
    expect(left.delete).toHaveBeenCalled();
  });

  it("keeps the exit code and both streams of a command", async () => {
    seen.v2 = { get: vi.fn().mockResolvedValue(sandbox()) };
    const box = (await vendor().connect("sbx_1"))!;
    await expect(box.exec("false")).resolves.toMatchObject({ exitCode: 3, stdout: "out", stderr: "err" });
  });

  it("reaches a port with a signed link that lasts as long as the sandbox", async () => {
    const source = sandbox();
    seen.v2 = { get: vi.fn().mockResolvedValue(source) };
    const box = (await vendor().connect("sbx_1"))!;
    await expect(box.endpoint(3344)).resolves.toEqual({ url: "https://signed.example", headers: {} });
    expect(source.ports.signedPreviewLink).toHaveBeenCalledWith(3344, { expiresInSeconds: 7200 });
  });

  it("checkpoints as a ready image", async () => {
    const source = sandbox();
    const get = vi.fn().mockResolvedValue({ status: "ready" });
    seen.v2 = { get: vi.fn().mockResolvedValue(source), images: { get } };
    await expect(vendor().snapshots!.create("sbx_1", { name: "ckpt" })).resolves.toEqual({ id: "ckpt" });
    expect(source.captureImage).toHaveBeenCalledWith({ name: "ckpt" });
    expect(get).toHaveBeenCalledWith("img_1", { wait: "ready", timeoutSeconds: 600 });
  });

  it("refuses a checkpoint whose image failed", async () => {
    const images = { get: vi.fn().mockResolvedValue({ status: "failed", error: "disk full" }) };
    seen.v2 = { get: vi.fn().mockResolvedValue(sandbox()), images };
    await expect(vendor().snapshots!.create("sbx_1", { name: "ckpt" })).rejects.toMatchObject({
      code: "provision_failed",
      message: "daytona snapshot: image ckpt is failed: disk full",
    });
  });

  it("names the state of an image that is still unfinished when the wait runs out", async () => {
    // The SDK's wait throws when its budget runs out; only a read without a wait returns an unfinished image.
    const timedOut = Object.assign(new Error("timed out"), { name: "RequestTimeoutError", statusCode: 408, code: "REQUEST_TIMEOUT" });
    const get = vi.fn(async (_id: string, options?: { wait?: string }) => {
      if (options?.wait !== undefined) throw timedOut;
      return { status: "building" };
    });
    seen.v2 = { get: vi.fn().mockResolvedValue(sandbox()), images: { get } };
    await expect(vendor().snapshots!.create("sbx_1", { name: "ckpt" })).rejects.toMatchObject({
      code: "provision_failed",
      message: "daytona snapshot: image ckpt is building",
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("lists only its own sandboxes that match the query", async () => {
    seen.v2 = {
      async *iter() {
        yield sandbox({ labels: { "tangle-bridge-run": "r", team: "a" }, name: "one" });
        yield sandbox({ id: "sbx_2", labels: { "tangle-bridge-run": "r", team: "b" }, name: "two" });
        yield sandbox({ id: "sbx_3", labels: { team: "a" } });
      },
    };
    await expect(vendor().list({ metadata: { team: "a" } })).resolves.toEqual([
      { id: "sbx_1", status: "running", name: "one", metadata: { "tangle-bridge-run": "r", team: "a" } },
    ]);
  });
});
