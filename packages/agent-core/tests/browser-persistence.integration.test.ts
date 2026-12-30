import { afterEach, expect, it, vi } from "vitest";
import { BrowserPersistence, createDefaultPlatformAdapter } from "../src/platform/index.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [undefined, "sdk_state:"],
  ["tenant:", "tenant:"],
  ["", ""],
] as const)("preserves persisted state for prefix %s", async (prefix, storedPrefix) => {
  const key = storedPrefix + "work:δ";
  const entries = new Map([[key, '{"revision":2}'], [key + ":history", "[1,2]"]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => entries.set(k, v),
    removeItem: (k: string) => entries.delete(k),
  });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", {});
  const persistence = prefix === undefined
    ? createDefaultPlatformAdapter().persistence!
    : new BrowserPersistence(prefix);

  expect(await persistence.loadState("work:δ")).toEqual({ revision: 2 });
  await persistence.saveState("work:δ", { revision: 3 });
  expect([...entries]).toEqual([[key, '{"revision":3}'], [key + ":history", "[1,2]"]]);
  entries.set(key, "{");
  expect(await persistence.loadState("work:δ")).toBeNull();
  await persistence.clearState("work:δ");
  expect([...entries]).toEqual([[key + ":history", "[1,2]"]]);
});

it("subscribes and unsubscribes using the same persisted key", () => {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const listener = vi.fn();
  const unsubscribe = new BrowserPersistence("custom_").onExternalChange("a:b", listener);
  const send = (key: string, newValue: string) =>
    target.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
  send("sdk_state:a:b", "1");
  send("custom_a:b", "bad JSON");
  send("custom_a:b", '{"id":7}');
  unsubscribe();
  send("custom_a:b", "2");
  expect(listener.mock.calls).toEqual([[{ id: 7 }]]);
});

it("allows reads and writes when browser storage is unavailable", async () => {
  vi.stubGlobal("localStorage", undefined);
  const persistence = new BrowserPersistence();
  await persistence.saveState("offline", 1);
  expect(await persistence.loadState("offline")).toBeNull();
  await persistence.clearState("offline");
});
