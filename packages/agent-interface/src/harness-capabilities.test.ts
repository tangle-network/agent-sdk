import { describe, expect, it } from "vitest";
import {
  findModelEfforts,
  harnessHonorsEffort,
  harnessHonorsModel,
  harnessHonorsSelectors,
  harnessModelExclusions,
  harnessModelSupport,
  harnessProviders,
  harnessReasoningEfforts,
  harnessSupportsModel,
  harnessSystemPromptIntents,
  modelProvider,
  nativeReasoningControl,
  preferredHarnessForModel,
  reasoningCell,
  reasoningEffortsFor,
  resolveModelProvider,
  snapHarnessToModel,
  snapModelToHarness,
} from "./harness-capabilities.js";
import { type HarnessType, harnessTypeSchema } from "./harness.js";
import { REASONING_EFFORTS } from "./agent-profile.js";

const CATALOG = [
  "anthropic/claude-opus-4-6",
  "anthropic/claude-sonnet-4-6",
  "openai/gpt-5",
  "openai/gpt-5-mini",
  "moonshot/kimi-k2",
  "zai/glm-4.7",
];

describe("modelProvider", () => {
  it("extracts the provider prefix, or null for a bare id", () => {
    expect(modelProvider("anthropic/claude-opus-4-6")).toBe("anthropic");
    expect(modelProvider("openrouter/openai/gpt-5")).toBe("openrouter");
    expect(modelProvider("gemini-2.5-flash-lite")).toBeNull();
    expect(modelProvider("")).toBeNull();
  });
});

describe("harness ↔ model compatibility", () => {
  it("claude-code, codex and kimi-code run any router-served model, not only their vendor's", () => {
    // The Router translates every non-vendor model on the Messages and Responses wires to chat
    // completions; managed Kimi Code speaks chat completions to it.
    for (const harness of ["claude-code", "codex", "kimi-code"] as const) {
      expect(harnessProviders(harness)).toBeNull();
      for (const model of [
        "anthropic/claude-sonnet-4-6",
        "openai/gpt-5",
        "google/gemini-2.5-flash-lite",
        "zai/glm-5.3",
        "glm-5.3",
      ]) {
        expect(harnessSupportsModel(harness, model), `${harness} ${model}`).toBe(true);
      }
    }
  });

  it("nanoclaw is router-backed — it runs any provider", () => {
    expect(harnessProviders("nanoclaw")).toBeNull();
    expect(harnessSupportsModel("nanoclaw", "openai/gpt-5")).toBe(true);
    expect(harnessSupportsModel("nanoclaw", "anthropic/claude-sonnet-4-6")).toBe(true);
  });

  it("cursor accepts router models without changing the harness", () => {
    expect(harnessProviders("cursor")).toBeNull();
    expect(harnessSupportsModel("cursor", "openai/gpt-5")).toBe(true);
    expect(harnessSupportsModel("cursor", "anthropic/claude-sonnet-4-6")).toBe(true);
    expect(snapHarnessToModel("cursor", "zai/glm-4.7")).toBe("cursor");
    expect(harnessHonorsModel("cursor")).toBe(true);
    // Cursor takes an effort only inside its model id (`model[effort=high]`), which no launcher writes.
    expect(harnessHonorsSelectors("cursor")).toBe(true);
  });

  it("prime is router-backed and expresses the pi line's full thinking set", () => {
    expect(harnessProviders("prime")).toBeNull();
    expect(harnessSupportsModel("prime", "zai/glm-5.2")).toBe(true);
    expect(snapHarnessToModel("prime", "zai/glm-5.2")).toBe("prime");
    expect(harnessReasoningEfforts("prime")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "ultracode",
    ]);
  });

  it("a sentinel id with no resolvable provider is left to the harness", () => {
    expect(harnessSupportsModel("claude-code", "default")).toBe(true);
    expect(harnessSupportsModel("codex", "my-finetune")).toBe(true);
  });

  it("a bare catalog id resolves its provider before the lock applies", () => {
    expect(resolveModelProvider("claude-sonnet-5-5")).toBe("anthropic");
    expect(resolveModelProvider("gpt-5.5")).toBe("openai");
    expect(resolveModelProvider("o3")).toBe("openai");
    expect(resolveModelProvider("glm-5.3")).toBe("zai");
    expect(resolveModelProvider("gemini-2.5-flash-lite")).toBe("google");
    expect(resolveModelProvider("default")).toBeNull();
    expect(preferredHarnessForModel("claude-sonnet-5-5")).toBe("claude-code");
  });
});

describe("measured harness × model exclusions", () => {
  it("refuses the pi pairs measured to fail on production, and keeps the pairs that passed", () => {
    const medium = { reasoningEffort: "medium" as const };
    expect(harnessSupportsModel("pi", "anthropic/claude-sonnet-5-5", medium)).toBe(false);
    expect(harnessSupportsModel("pi", "anthropic/claude-opus-5-5", medium)).toBe(false);
    expect(harnessSupportsModel("pi", "openai/gpt-5.6-luna", medium)).toBe(false);
    expect(harnessSupportsModel("pi", "google/gemini-3.8-flash", medium)).toBe(true);
    expect(harnessSupportsModel("pi", "openai/gpt-5.5", medium)).toBe(true);
    expect(harnessSupportsModel("pi", "zai/glm-5.3", medium)).toBe(true);
    for (const model of [
      "anthropic/claude-sonnet-5-5",
      "openai/gpt-5.6-luna",
      "google/gemini-3.8-flash",
      "zai/glm-5.3",
    ]) {
      expect(harnessSupportsModel("opencode", model, medium)).toBe(true);
    }
  });

  it("applies a reasoning-only exclusion only when a reasoning effort is requested", () => {
    expect(harnessSupportsModel("pi", "anthropic/claude-sonnet-5-5")).toBe(true);
    expect(
      harnessSupportsModel("pi", "anthropic/claude-sonnet-5-5", { reasoningEffort: "none" }),
    ).toBe(true);
    expect(harnessSupportsModel("pi", "openai/gpt-5.6-luna", { reasoningEffort: null })).toBe(true);
  });

  it("matches bare catalog ids through their provider", () => {
    expect(harnessSupportsModel("pi", "claude-sonnet-5-5", { reasoningEffort: "high" })).toBe(false);
    expect(harnessSupportsModel("pi", "gemini-3.8-flash")).toBe(true);
  });

  it("names the measurement in the refusal", () => {
    const support = harnessModelSupport("pi", "anthropic/claude-sonnet-5-5", {
      reasoningEffort: "medium",
    });
    expect(support.supported).toBe(false);
    if (support.supported) return;
    expect(support.exclusion?.measuredOn).toBe("2026-10-05");
    expect(support.message).toContain(
      "Harness pi cannot run anthropic/claude-sonnet-5-5 with a reasoning effort",
    );
    expect(support.message).toContain("Remove model.reasoningEffort");
    expect(support.message).toContain("agent-container/issues/9382");
  });

  it("every exclusion names a router-backed harness, a date and evidence", () => {
    for (const entry of harnessModelExclusions) {
      expect(harnessProviders(entry.harness)).toBeNull();
      expect(entry.measuredOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.evidence).toMatch(/^https:\/\//);
    }
  });

  it("preferredHarnessForModel maps a vendor provider to its native harness, though others also run it", () => {
    expect(preferredHarnessForModel("anthropic/claude-opus-4-6")).toBe("claude-code");
    expect(preferredHarnessForModel("openai/gpt-5")).toBe("codex");
    expect(preferredHarnessForModel("moonshot/kimi-k2")).toBe("kimi-code");
    expect(preferredHarnessForModel("zai/glm-4.7")).toBeNull();
    expect(preferredHarnessForModel("default")).toBeNull();
    // A model's native harness is the one it adopts, not the only one that runs it.
    expect(harnessSupportsModel("opencode", "anthropic/claude-opus-4-6")).toBe(true);
    expect(harnessSupportsModel("claude-code", "openai/gpt-5")).toBe(true);
  });
});

describe("snapModelToHarness", () => {
  it("leaves an already-compatible model unchanged, so a caller's model is never replaced", () => {
    // claude-code and codex run every router-served model; neither snaps to its own vendor.
    expect(snapModelToHarness("claude-code", "openai/gpt-5", CATALOG)).toBe("openai/gpt-5");
    expect(snapModelToHarness("codex", "anthropic/claude-sonnet-4-6", CATALOG)).toBe(
      "anthropic/claude-sonnet-4-6",
    );
    expect(snapModelToHarness("claude-code", "zai/glm-4.7", CATALOG)).toBe("zai/glm-4.7");
    expect(snapModelToHarness("opencode", "openai/gpt-5", CATALOG)).toBe("openai/gpt-5");
    expect(snapModelToHarness("nanoclaw", "openai/gpt-5", CATALOG)).toBe("openai/gpt-5");
    expect(snapModelToHarness("kimi-code", "zai/glm-5.3", CATALOG)).toBe("zai/glm-5.3");
  });
});

describe("snapHarnessToModel", () => {
  it("keeps the harness when it already runs the model", () => {
    expect(snapHarnessToModel("claude-code", "anthropic/claude-opus-4-6")).toBe("claude-code");
    expect(snapHarnessToModel("claude-code", "openai/gpt-5")).toBe("claude-code");
    expect(snapHarnessToModel("codex", "zai/glm-4.7")).toBe("codex");
    expect(snapHarnessToModel("claude-code", "moonshot/kimi-k2")).toBe("claude-code");
    expect(snapHarnessToModel("nanoclaw", "openai/gpt-5")).toBe("nanoclaw");
    expect(snapHarnessToModel("kimi-code", "zai/glm-4.7")).toBe("kimi-code");
  });
});

describe("reasoning efforts", () => {
  const sent = (harness: HarnessType, model?: string) =>
    REASONING_EFFORTS.map((effort) => nativeReasoningControl(harness, effort, model));
  const upstream = (harness: HarnessType, model?: string) =>
    REASONING_EFFORTS.map((effort) => reasoningCell(harness, effort, model).upstream);

  it("sends each pinned CLI the token it documents for every level", () => {
    // Read from each CLI at the version `harnessEfforts` names; a level a CLI lacks rises to its next one.
    const full = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    const off = ["off", ...full.slice(1)];
    const fromLow = ["none", "low", ...full.slice(2)];
    expect(Object.fromEntries(harnessTypeSchema.options.map((h) => [h, sent(h)]))).toEqual({
      "claude-code": ["low", "low", "low", "medium", "high", "xhigh", "max"],
      codex: [...full.slice(0, -1), "ultra"],
      opencode: [null, ...full.slice(1, -1), "xhigh"],
      "kimi-code": ["off", ...fromLow.slice(1)],
      pi: off, prime: off, openclaw: off,
      amp: full, "factory-droids": full, grok: full, "github-copilot": full, hermes: full,
      nanocode: fromLow,
      "deepseek-harness": ["off", "low", "low", "high", "high", "max", "max"],
      goose: ["none", "low", "low", "medium", "high", "max", "max"],
      gemini: ["minimal", "minimal", "low", "medium", "high", "high", "high"],
      cursor: fromLow,
      ...Object.fromEntries(
        ["nanoclaw", "exo", "acp", "cli-base", "qwen-code"]
          .map((h) => [h, full.map(() => null)]),
      ),
    });
  });

  it("reaches each model at the level its vendor runs, whichever harness carries it", () => {
    // DeepSeek documents medium and xhigh as high; the GLM Coding Plan and GLM-5.3 have no medium.
    expect(upstream("pi", "deepseek/deepseek-v4.1-flash")).toEqual(["none", "low", "low", "high", "high", "high", "max"]);
    expect(upstream("opencode", "glm-5p3-flash")).toEqual(["low", "low", "low", "high", "high", "max", "max"]);
    expect(upstream("claude-code", "claude-opus-4-6")).toEqual(["low", "low", "low", "medium", "high", "high", "max"]);
    expect(upstream("grok", "x-ai/grok-4.7")).toEqual(["low", "low", "low", "medium", "high", "xhigh", "xhigh"]);
    // A CLI that hands its token to the model unchanged is sent the resolved one.
    expect(sent("opencode", "deepseek-v4p1-flash")).toEqual([null, "low", "low", "high", "high", "high", "max"]);
    expect(sent("kimi-code", "moonshotai/kimi-k3")).toEqual(["low", "low", "low", "high", "high", "max", "max"]);
    expect(sent("kimi-code", "moonshotai/kimi-k2.6")).toEqual(["off", "on", "on", "on", "on", "on", "on"]);
    // Gemini CLI has no budget control for the models that take one.
    expect(sent("gemini", "gemini-3.8-pro")).toEqual(["low", "low", "low", "medium", "high", "high", "high"]);
    expect(sent("gemini", "google/gemini-2.5-pro").every((token) => token === null)).toBe(true);
    // Codex runs `ultra` as medium for a model outside its own catalog.
    expect(sent("codex", "zai/glm-5.3").at(-1)).toBe("max");
    expect(sent("codex", "gpt-6.2-sol").at(-1)).toBe("ultra");
  });

  it("offers a pair only the levels both take", () => {
    expect(reasoningEffortsFor("claude-code", { id: "zai/glm-5.3" })).toEqual(["low", "high", "ultracode"]);
    expect(reasoningEffortsFor("claude-code", { id: "claude-opus-4-6" })).toEqual(["low", "medium", "high", "ultracode"]);
    expect(reasoningEffortsFor("codex", { id: "gpt-6.1-sol" })).toEqual(["low", "medium", "high", "xhigh", "ultracode"]);
    expect(reasoningEffortsFor("claude-code", { id: "claude-haiku-4-5-20251001" })).toEqual(["none"]);
    expect(reasoningEffortsFor("claude-code", { supportsReasoning: false })).toEqual(["none"]);
    expect(reasoningEffortsFor("claude-code", { maxEffort: "medium" })).toEqual(["low", "medium"]);
    expect(reasoningEffortsFor("nanoclaw")).toEqual(["none"]);
  });

  it("tells apart ids that share a prefix", () => {
    const efforts = (id: string) => findModelEfforts(id)?.efforts.join(" ");
    const lowToMax = "low medium high xhigh max";
    for (const id of ["claude-opus-5", "claude-opus-5-20260901", "claude-opus-4.8", "anthropic/claude-haiku-5-5"])
      expect(efforts(id), id).toBe(`none ${lowToMax}`);
    for (const id of ["claude-opus-5-6", "claude-sonnet-5.5:batch", "claude-fable-5", "openai/gpt-6.3-astra", "gpt-6.1-terra-pro", "MiniMax-M4"])
      expect(efforts(id), id).toBe(lowToMax);
    for (const id of ["claude-3-5-sonnet-latest", "claude-sonnet-4-5-20250929", "claude-opus-4-1", "gpt-4o-mini", "grok-4.20"])
      expect(efforts(id), id).toBe("");
    // A release the table has not read is not narrowed.
    for (const id of ["glm-6", "grok-5", "claude-opus-6", "scripted-model", undefined])
      expect(findModelEfforts(id), id).toBeUndefined();
  });
});

describe("per-turn selector support", () => {
  it("honors both selectors for the mainstream agent harnesses", () => {
    for (const h of ["opencode", "claude-code", "codex", "kimi-code"] as const) {
      expect(harnessHonorsModel(h)).toBe(true);
      expect(harnessHonorsEffort(h)).toBe(true);
      expect(harnessHonorsSelectors(h)).toBe(true);
    }
  });

  it("flags harnesses that drop the per-turn model", () => {
    for (const h of ["amp", "openclaw", "nanoclaw"] as const) {
      expect(harnessHonorsModel(h)).toBe(false);
    }
    expect(harnessHonorsModel("factory-droids")).toBe(true);
  });

  it("flags harnesses that drop the reasoning effort", () => {
    for (const h of ["nanoclaw", "acp", "exo"] as const) {
      expect(harnessHonorsEffort(h)).toBe(false);
    }
    for (const h of ["openclaw", "factory-droids", "hermes"] as const) {
      expect(harnessHonorsEffort(h)).toBe(true);
    }
  });

  it("harnessHonorsSelectors is the AND of both", () => {
    expect(harnessHonorsSelectors("amp")).toBe(false);
    expect(harnessHonorsSelectors("factory-droids")).toBe(true);
    expect(harnessHonorsSelectors("openclaw")).toBe(false); // effort yes, model no
  });

});

describe("system-prompt intents", () => {
  it("gives each harness the intents its own controls execute, not the union", () => {
    // claude-code / pi own both: --system-prompt drops the built-in prompt,
    // --append-system-prompt keeps it and adds after it.
    expect(harnessSystemPromptIntents("claude-code")).toEqual({ replace: true, append: true });
    expect(harnessSystemPromptIntents("pi")).toEqual({ replace: true, append: true });
    // codex / gemini own replacement only (model_instructions_file, .gemini/system.md).
    expect(harnessSystemPromptIntents("codex")).toEqual({ replace: true, append: false });
    expect(harnessSystemPromptIntents("gemini")).toEqual({ replace: true, append: false });
    expect(harnessSystemPromptIntents("opencode")).toEqual({ replace: true, append: true });
  });

  it("refuses both for every harness with no system-prompt control of its own", () => {
    for (const h of [
      "nanoclaw",
      "kimi-code",
      "hermes",
      "openclaw",
      "amp",
      "factory-droids",
      "cursor",
      "acp",
      "cli-base",
    ] as const) {
      expect(harnessSystemPromptIntents(h)).toEqual({ replace: false, append: false });
    }
  });

  it("refuses both when the harness is unknown at declaration time", () => {
    // An adapter that cannot name its harness cannot promise either intent. `false` means
    // "refuse", never "substitute the other intent silently".
    expect(harnessSystemPromptIntents(undefined)).toEqual({ replace: false, append: false });
  });

  it("covers every harness in the union, so a new one refuses by default", () => {
    for (const h of harnessTypeSchema.options) {
      const intents = harnessSystemPromptIntents(h);
      expect(typeof intents.replace).toBe("boolean");
      expect(typeof intents.append).toBe("boolean");
    }
    // Exactly the measured owners, so widening the table is a deliberate edit here.
    const replacers = harnessTypeSchema.options.filter((h) => harnessSystemPromptIntents(h).replace);
    const appenders = harnessTypeSchema.options.filter((h) => harnessSystemPromptIntents(h).append);
    expect([...replacers].sort()).toEqual(["claude-code", "codex", "gemini", "opencode", "pi", "prime"]);
    expect([...appenders].sort()).toEqual(["claude-code", "opencode", "pi", "prime"]);
  });
});
