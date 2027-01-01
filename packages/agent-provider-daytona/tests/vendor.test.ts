import { afterEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const get = vi.fn();
const searchIter = vi.fn();
const imagesGet = vi.fn();

vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    v2 = {
      create,
      get,
      searchIter,
      images: { get: imagesGet },
    };
  },
}));

const { daytonaVendor } = await import("../src/index.js");

afterEach(() => {
  vi.clearAllMocks();
});

function sandbox(overrides: Record<string, unknown> = {}) {
  return {
    id: "sbx_1",
    name: "box-1",
    state: "started",
    region: "us",
    labels: { "tangle-bridge-run": "run-1", team: "a" },
    process: {},
    fs: {},
    ports: {},
    refreshData: vi.fn(),
    wait: vi.fn(),
    delete: vi.fn(),
    captureImage: vi.fn(),
    ...overrides,
  };
}

describe("daytona v2 vendor", () => {
  it("creates from the box image with a 2 h delete timeout and idle disabled", async () => {
    create.mockResolvedValue(sandbox());
    const vendor = daytonaVendor({ snapshot: "tangle-cli-bridge-box-test", target: "us" });
    const created = await vendor.create({
      metadata: { "tangle-bridge-run": "run-1" },
      env: {},
      lifetimeMs: 2 * 60 * 60 * 1000,
    });
    expect(created.id).toBe("sbx_1");
    expect(create).toHaveBeenCalledWith(
      "tangle-cli-bridge-box-test",
      expect.objectContaining({
        user: "node",
        waitSeconds: 600,
        region: "us",
        lifecyclePolicy: { timeoutSeconds: 7200, onTimeout: "delete", idleExpirySeconds: -1 },
      }),
    );
  });

  it("waits when create returns before the sandbox has started", async () => {
    const pending = sandbox({ state: "creating" });
    pending.wait.mockImplementation(async () => {
      pending.state = "started";
      return pending;
    });
    create.mockResolvedValue(pending);
    const vendor = daytonaVendor({ snapshot: "box" });
    await vendor.create({ metadata: { "tangle-bridge-run": "run-1" }, env: {}, lifetimeMs: 60_000 });
    expect(pending.wait).toHaveBeenCalledWith({ until: "started", timeoutSeconds: 600 });
  });

  it("lists only sandboxes that carry the bridge run tag", async () => {
    searchIter.mockReturnValue((async function* () {
      yield sandbox();
      yield sandbox({ id: "sbx_2", labels: { other: "1" } });
    })());
    const vendor = daytonaVendor({});
    await expect(vendor.list({})).resolves.toEqual([
      { id: "sbx_1", status: "running", name: "box-1", metadata: { "tangle-bridge-run": "run-1", team: "a" } },
    ]);
  });

  it("captures a named image for a checkpoint and waits until it is ready", async () => {
    const source = sandbox();
    source.captureImage.mockResolvedValue({ id: "img_1", name: "tangle-ckpt-1", status: "building" });
    get.mockResolvedValue(source);
    imagesGet.mockResolvedValue({ id: "img_1", name: "tangle-ckpt-1", status: "ready", createdAt: "2027-01-01T00:00:00Z" });
    const vendor = daytonaVendor({});
    await expect(vendor.snapshots!.create("sbx_1", { name: "tangle-ckpt-1" })).resolves.toEqual({
      id: "tangle-ckpt-1",
      createdAt: "2027-01-01T00:00:00Z",
    });
    expect(source.captureImage).toHaveBeenCalledWith({ name: "tangle-ckpt-1" });
    expect(imagesGet).toHaveBeenCalledWith("img_1", { wait: "ready", timeoutSeconds: 600 });
  });
});
