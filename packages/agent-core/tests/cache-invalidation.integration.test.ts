import { describe, expect, it } from "vitest";
import { ResponseCache } from "../src/cache/index.js";

describe("response cache prefix invalidation", () => {
  it("removes matching paths and their parameter variants, retaining unrelated entries", async () => {
    const cache = new ResponseCache<string>();
    await cache.set("/runs/1", "first");
    await cache.set("/runs/2", "second", { params: { detail: true } });
    await cache.set("/runs-archive/1", "archived");
    await cache.invalidatePrefix("/missing/");
    expect(await cache.get("/runs/1")).toBe("first");

    await cache.invalidatePrefix("/runs/");
    expect(await cache.get("/runs/1")).toBeUndefined();
    expect(await cache.get("/runs/2", { detail: true })).toBeUndefined();
    expect(await cache.get("/runs-archive/1")).toBe("archived");
    await cache.clear();
    expect(await cache.get("/runs-archive/1")).toBeUndefined();
  });

  it("matches generated keys and accepts the empty prefix", async () => {
    const cache = new ResponseCache<number>({ keyGenerator: (path, params) => `${params?.tenant}/${path}` });
    await cache.set("run", 1, { params: { tenant: "blue" } });
    await cache.set("run", 2, { params: { tenant: "red" } });
    await cache.invalidatePrefix("blue/");
    expect(await cache.get("run", { tenant: "blue" })).toBeUndefined();
    expect(await cache.get("run", { tenant: "red" })).toBe(2);
    await cache.invalidatePrefix("");
    expect(await cache.get("run", { tenant: "red" })).toBeUndefined();
  });
});
