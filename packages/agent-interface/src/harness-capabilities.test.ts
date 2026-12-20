import { describe, expect, it } from "vitest";
import {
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

describe("reasoning effort support", () => {
  it("offers each harness its real adapter set, not the generic ladder", () => {
    // no-thinking runners
    expect(harnessReasoningEfforts("cli-base")).toEqual(["none"]);
    // Explicit sets match each native CLI; model data narrows them later.
    // codex accepts `none` (thinking off) — the picker hid it for months while
    // the API enumerated it first.
    expect(harnessReasoningEfforts("codex")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "ultracode",
    ]);
    // pi's `--thinking` tops out at `max`, which canonical `ultracode` reaches.
    expect(harnessReasoningEfforts("pi")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "ultracode",
    ]);
    expect(harnessReasoningEfforts("openclaw")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "ultracode",
    ]);
    // claude: real `--effort` ladder low…max (ultracode stands in for max); no none/minimal
    expect(harnessReasoningEfforts("claude-code")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "ultracode",
    ]);
    // kimi: binary toggle (none = off, high = on)
    expect(harnessReasoningEfforts("kimi-code")).toEqual(["none", "high"]);
    // nanocode 0.7.0 has no `minimal`; goose 1.64.0 also reads `xhigh` as its `max`.
    expect(harnessReasoningEfforts("nanocode")).toEqual([
      "none", "low", "medium", "high", "xhigh", "ultracode",
    ]);
    expect(harnessReasoningEfforts("goose")).toEqual([
      "none", "low", "medium", "high", "ultracode",
    ]);
    // pass-through / router-driven: full ladder (narrowed later by the model)
    expect(harnessReasoningEfforts("opencode")).toContain("ultracode");
  });

  it("nanoclaw expresses only `none` (its runner sends no thinking flag)", () => {
    expect(harnessReasoningEfforts("nanoclaw")).toEqual(["none"]);
  });

  it("narrows by the model's own capability", () => {
    expect(reasoningEffortsFor("claude-code", { supportsReasoning: false })).toEqual(["none"]);
    // claude's set is low…ultracode; a model capped at `medium` trims the tail.
    expect(reasoningEffortsFor("claude-code", { maxEffort: "medium" })).toEqual([
      "low",
      "medium",
    ]);
    expect(reasoningEffortsFor("codex", { maxEffort: "high" })).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(reasoningEffortsFor("codex", { maxEffort: "ultracode" })).toEqual(
      harnessReasoningEfforts("codex"),
    );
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
    for (const h of ["amp", "hermes", "nanoclaw", "acp"] as const) {
      expect(harnessHonorsEffort(h)).toBe(false);
    }
    expect(harnessHonorsEffort("openclaw")).toBe(true); // honors effort, not model
    // droid 1.21.0 takes `-r` and a `reasoningEffort` session setting.
    expect(harnessHonorsEffort("factory-droids")).toBe(true);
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

/** Harnesses whose CLI takes a native effort control. */
const CONTROLLED = [
  "claude-code",
  "codex",
  "pi",
  "prime",
  "openclaw",
  "kimi-code",
  "opencode",
  "factory-droids",
  "grok",
  "github-copilot",
  "nanocode",
  "goose",
] as const satisfies readonly HarnessType[];

describe("nativeReasoningControl", () => {
  it("maps the ladder onto each harness's own control token", () => {
    // Pinned against the argv builders that spawn each CLI. A rung renamed upstream must be
    // changed here, where both the adapter and the receipt check read it.
    expect(REASONING_EFFORTS.map((e) => nativeReasoningControl("claude-code", e))).toEqual([
      "low", "low", "low", "medium", "high", "xhigh", "max",
    ]);
    expect(REASONING_EFFORTS.map((e) => nativeReasoningControl("codex", e))).toEqual([
      "none", "minimal", "low", "medium", "high", "xhigh", "ultra",
    ]);
    for (const harness of ["pi", "prime", "openclaw"] as const) {
      expect(REASONING_EFFORTS.map((e) => nativeReasoningControl(harness, e))).toEqual([
        "off", "minimal", "low", "medium", "high", "xhigh", "max",
      ]);
    }
    expect(REASONING_EFFORTS.map((e) => nativeReasoningControl("kimi-code", e))).toEqual([
      "--no-thinking", "--no-thinking", "--no-thinking", null, "--thinking", "--thinking", "--thinking",
    ]);
    expect(REASONING_EFFORTS.map((e) => nativeReasoningControl("opencode", e))).toEqual([
      null, "minimal", "low", "medium", "high", "xhigh", "xhigh",
    ]);
    // droid 1.21.0, grok 1.0.92 and copilot 1.0.116 take none…max and refuse anything else.
    for (const harness of ["factory-droids", "grok", "github-copilot"] as const) {
      expect(REASONING_EFFORTS.map((e) => nativeReasoningControl(harness, e))).toEqual([
        "none", "minimal", "low", "medium", "high", "xhigh", "max",
      ]);
    }
    // nanocode 0.7.0 `-t` and goose 1.64.0 GOOSE_THINKING_EFFORT have no `minimal`.
    for (const harness of ["nanocode", "goose"] as const) {
      expect(REASONING_EFFORTS.map((e) => nativeReasoningControl(harness, e))).toEqual([
        "none", "low", "low", "medium", "high", "xhigh", "max",
      ]);
    }
  });

  it("resolves opencode's ultracode to the model's own ceiling", () => {
    // Z.ai refuses `ultracode` with 400 code 1210 and accepts `max`; GPT-6 refuses `max`.
    expect(nativeReasoningControl("opencode", "ultracode", "zai/glm-5.3")).toBe("max");
    expect(nativeReasoningControl("opencode", "ultracode", "glm-4.6")).toBe("max");
    expect(nativeReasoningControl("opencode", "ultracode", "openai/gpt-6")).toBe("xhigh");
    expect(nativeReasoningControl("opencode", "high", "zai/glm-5.3")).toBe("high");
  });

  it("answers null for a harness that applies no native control", () => {
    // gemini derives thinking from the model, and the rest plumb no thinking flag. Asserting a
    // token for them refuses a legitimate run, which is why the default is `null`, not the request.
    for (const harness of harnessTypeSchema.options) {
      if ((CONTROLLED as readonly string[]).includes(harness)) continue;
      for (const effort of REASONING_EFFORTS) {
        expect(nativeReasoningControl(harness, effort)).toBeNull();
      }
    }
  });

  it("applies a native control for every effort above none that a controlled harness admits", () => {
    // An admitted rung that reaches the process as no control runs at the CLI's default effort.
    // opencode `none` alone omits its flag (the sandbox adapter's production behavior).
    for (const harness of CONTROLLED) {
      for (const effort of harnessReasoningEfforts(harness)) {
        if (harness === "opencode" && effort === "none") continue;
        expect(nativeReasoningControl(harness, effort), `${harness} ${effort}`).not.toBeNull();
      }
    }
  });

  it("applies no control when nothing was requested", () => {
    for (const harness of harnessTypeSchema.options) {
      expect(nativeReasoningControl(harness, null)).toBeNull();
    }
  });

  it("never claims a control for a harness whose runner drops the effort", () => {
    for (const harness of harnessTypeSchema.options) {
      if (harnessHonorsEffort(harness)) continue;
      for (const effort of REASONING_EFFORTS) {
        expect(nativeReasoningControl(harness, effort)).toBeNull();
      }
    }
  });
});
