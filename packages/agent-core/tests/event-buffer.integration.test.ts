import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBuffer } from "../src/events/index.js";

describe("reconnect replay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("accepts the same ID again at expiry, before periodic cleanup", () => {
    const buffer = new EventBuffer<string>({ ttlMs: 10 });
    buffer.push("a", "first");
    vi.advanceTimersByTime(9);
    buffer.push("b", "second");
    buffer.push("a", "duplicate");
    expect(buffer.getAll().map((event) => event.data)).toEqual(["first", "second"]);

    vi.advanceTimersByTime(1);
    buffer.push("a", "replacement");
    expect(buffer.getAll().map((event) => event.data)).toEqual(["second", "replacement"]);
    expect(buffer.getSince("b")).toEqual([
      { id: "a", data: "replacement", timestamp: 10, eventType: undefined },
    ]);
  });

  it.each(["a", "b"])("admits %s after a reader changes the buffered timestamp", (id) => {
    vi.setSystemTime(100);
    const buffer = new EventBuffer<string>({ maxSize: 1, ttlMs: 10, overflowStrategy: "drop-newest" });
    buffer.push("a", "old");
    buffer.getAll()[0]!.timestamp = 90;
    buffer.push(id, "replacement");
    expect(buffer.getAll().map((event) => event.data)).toEqual(["replacement"]);
  });

  it("drops a NaN replay timestamp and releases its ID", () => {
    const buffer = new EventBuffer<string>({ maxSize: 1, ttlMs: 10, overflowStrategy: "drop-newest" });
    buffer.push("a", "old");
    buffer.getAll()[0]!.timestamp = Number.NaN;
    expect(buffer.getAll()).toEqual([]);

    buffer.push("a", "replacement");
    expect(buffer.getAll().map((event) => event.data)).toEqual(["replacement"]);
  });

  it.each(["drop-newest", "drop-oldest"] as const)(
    "%s admits a new ID into an expired slot and still enforces the limit",
    (overflowStrategy) => {
      const buffer = new EventBuffer<number>({ maxSize: 2, ttlMs: 10, overflowStrategy });
      buffer.push("a", 1);
      vi.advanceTimersByTime(5);
      buffer.push("b", 2);
      vi.advanceTimersByTime(5);
      buffer.push("c", 3);
      buffer.push("d", 4);
      const ids = buffer.getAll().map((event) => event.id);
      expect(ids).toEqual(overflowStrategy === "drop-newest" ? ["b", "c"] : ["c", "d"]);
    },
  );
});
