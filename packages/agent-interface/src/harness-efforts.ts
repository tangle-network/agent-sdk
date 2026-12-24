import { REASONING_EFFORTS, type ReasoningEffort } from "./agent-profile.js";
import type { HarnessType } from "./harness.js";
import {
  findModelEfforts,
  fromModelEffort,
  type ModelEffort,
  nearestModelEffort,
  toModelEffort,
} from "./model-efforts.js";

/**
 * Which reasoning levels each coding agent takes, and the exact token its process receives.
 *
 * Read from each CLI at the version named here. {@link reasoningCell} joins this table with the
 * model's own (`modelEffortRules`) and is the one answer a picker, a launcher and a check share.
 */
export interface HarnessEffortRule {
  /** The flag, setting or variable that carries the level. */
  readonly control: string;
  /** The CLI version the tokens were read from. */
  readonly version: string;
  /**
   * The token for each level the CLI takes. A level left out is not offered; asked for anyway, it
   * runs as the next one up, and above the CLI's highest as that. `null`: the level is taken by
   * sending nothing.
   */
  readonly tokens: Readonly<Partial<Record<ReasoningEffort, string | null>>>;
  /** The CLI hands the token to the model as it is, so a level the model lacks is resolved here. */
  readonly followsModel?: true;
  /** The CLI sends a level only for these models, and drops it without a word for any other. */
  readonly models?: RegExp;
}

const own = { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh" };
const full = { none: "none", ...own, ultracode: "max" };
const fromLow = { low: "low", medium: "medium", high: "high", xhigh: "xhigh", ultracode: "max" };
const thinking = { none: "off", ...own, ultracode: "max" };

/** A harness left out takes no level: its launcher drives no effort control. */
export const harnessEfforts: Readonly<Partial<Record<HarnessType, HarnessEffortRule>>> = {
  // An unknown value is warned about and replaced with the default, so the set must not overstate.
  "claude-code": { control: "--effort", version: "2.1.332", tokens: fromLow },
  // `ultra` is `max` plus delegation; see `codexTop` for the models it holds on.
  codex: { control: "-c model_reasoning_effort", version: "0.169.0", tokens: { ...full, ultracode: "ultra" } },
  opencode: { control: "--variant", version: "1.19.6", tokens: { ...full, none: null }, followsModel: true },
  // `thinking.effort`, which KIMI_MODEL_THINKING_EFFORT and config.toml both set.
  "kimi-code": { control: "thinking.effort", version: "2.6.3", tokens: { none: "off", ...fromLow }, followsModel: true },
  pi: { control: "--thinking", version: "1.6.1", tokens: thinking },
  prime: { control: "--thinking", version: "0.10.5", tokens: thinking },
  openclaw: { control: "--thinking", version: "2026.11.10", tokens: thinking },
  // Each of these refuses any other value. Amp takes one only with a model, on a new thread.
  amp: { control: "--effort", version: "0.0.1795651259", tokens: full },
  "factory-droids": { control: "reasoningEffort", version: "1.21.0", tokens: full },
  // grok refuses a level its model's config entry does not list.
  grok: { control: "--effort", version: "1.0.92", tokens: full, followsModel: true },
  "github-copilot": { control: "--effort", version: "1.0.116", tokens: full },
  hermes: { control: "agent.reasoning_effort", version: "0.23.4", tokens: full },
  // The ACP backend runs Hermes unless a profile names another agent, and only Hermes takes a level from it.
  acp: { control: "agent.reasoning_effort", version: "0.23.4", tokens: full },
  // `model.generationConfig.reasoning`: `none` is `false`, which stops it asking the model to think.
  "qwen-code": { control: "model.generationConfig.reasoning.effort", version: "0.31.0", tokens: { none: "none", ...fromLow } },
  nanocode: { control: "-t", version: "0.7.0", tokens: { none: "none", ...fromLow } },
  // An ACP config option; DeepSeek Harness serves DeepSeek models alone and refuses any other value.
  "deepseek-harness": {
    control: "reasoning_effort",
    version: "0.2.2-rc.5",
    tokens: { none: "off", low: "low", high: "high", ultracode: "max" },
    followsModel: true,
  },
  // The `modelConfigs` thinking level, an enum with these four. Gemini 2.5 and older take a token
  // budget in its place.
  gemini: {
    control: "thinkingConfig.thinkingLevel",
    version: "0.71.1",
    tokens: { minimal: "minimal", low: "low", medium: "medium", high: "high" },
    followsModel: true,
    models: /^(?!(?:.*\/)?gemini-[12]\.)/iu,
  },
  // The model's own `effort` parameter: `--model '<model>[effort=high]'`, or its ACP thought level.
  cursor: { control: "--model [effort]", version: "2026.11.22-e9042b2", tokens: { none: "none", ...fromLow }, followsModel: true },
  // goose parses `xhigh` as `max`, and ignores a value it cannot parse. Its OpenAI provider, the one
  // that takes a caller's endpoint, knows only these names to reason.
  goose: {
    control: "GOOSE_THINKING_EFFORT",
    version: "1.64.0",
    tokens: { none: "none", low: "low", medium: "medium", high: "high", ultracode: "max" },
    models: /(?:^|[-/])(?:o\d+(?:$|-)|gpt-[56](?:$|[-.]))|^grok-(?:4\.[35]|3-mini)/iu,
  },
};

const reaches = (rule: HarnessEffortRule, model: string | null | undefined) =>
  !rule.models || !model || rule.models.test(model);

/**
 * Codex sends `ultra` as `max` for a model in its own catalog, and as `medium` for any other. Its
 * catalog stops the Luna models at `max` (0.180.0, `codex debug models`).
 */
const codexTop = (model: string | undefined) =>
  model === undefined || /^(?:.*\/)?(?:gpt-(?!.*-luna)|codex-|o\d)/iu.test(model) ? "ultra" : "max";

/**
 * Qwen Code itself lowers `max` to `xhigh` on an OpenAI-compatible endpoint, but for the GPT models
 * its own table gives `max` (0.31.0 core/reasoning-effort.ts, openaiContentGenerator/provider/default.ts).
 */
const qwenTop = (model: string | undefined) =>
  /^(?:.*\/)?gpt-(?:5\.6(?:-(?:sol|terra|luna))?|6-astra)$/iu.test(model ?? "") ? "max" : "xhigh";

/** Whether a launcher can hand this harness a reasoning level at all. */
export function harnessHonorsEffort(harness: HarnessType): boolean {
  return harnessEfforts[harness] !== undefined;
}

/** The levels a harness takes, whatever the model; `none` alone when it takes no control. */
export function harnessReasoningEfforts(harness: HarnessType): readonly ReasoningEffort[] {
  const tokens = harnessEfforts[harness]?.tokens;
  return tokens ? REASONING_EFFORTS.filter((effort) => effort in tokens) : ["none"];
}

/** What the caller knows about a model's own reasoning capability (from a model catalog). */
export interface ModelReasoningCapability {
  /** The model's id. It narrows the levels to those its vendor documents. */
  id?: string;
  /** Does the model reason at all? `false` → only `none` is offered, on any harness. */
  supportsReasoning?: boolean;
  /** The model's own ceiling, if narrower than the harness's. */
  maxEffort?: ReasoningEffort;
}

/**
 * The levels a (harness, model) pair takes exactly, low to high: a picker offers these and no
 * others. `["none"]` when the pair has no level to choose.
 */
export function reasoningEffortsFor(
  harness: HarnessType,
  model?: ModelReasoningCapability | null,
): readonly ReasoningEffort[] {
  if (model?.supportsReasoning === false) return ["none"];
  const rule = harnessEfforts[harness];
  if (rule && !reaches(rule, model?.id)) return ["none"];
  const listed = findModelEfforts(model?.id)?.efforts;
  const cap = model?.maxEffort ? REASONING_EFFORTS.indexOf(model.maxEffort) : -1;
  const efforts = harnessReasoningEfforts(harness).filter(
    (effort) =>
      (!listed || listed.includes(toModelEffort(effort))) &&
      (cap < 0 || REASONING_EFFORTS.indexOf(effort) <= cap),
  );
  return efforts.length > 0 ? efforts : ["none"];
}

/**
 * Whether an authored seat may name this level. A level the model rounds is allowed, and
 * {@link reasoningCell} says what it runs as. A depth on a model whose thinking is only on or off
 * is not: nothing runs near it.
 */
export function seatHonorsEffort(harness: HarnessType, effort: ReasoningEffort, model: string): boolean {
  return harnessHonorsEffort(harness) && harnessReasoningEfforts(harness).includes(effort)
    && (!findModelEfforts(model)?.onOff || reasoningCell(harness, effort, model).offered);
}

/**
 * The exact token the harness process receives for a level, shared by argv builders and receipt
 * verification. A level the harness lacks runs as its next one up, or as its highest; `null` means
 * no control is sent.
 */
export function nativeReasoningControl(
  harness: HarnessType,
  effort: ReasoningEffort | null,
  model?: string,
): string | null {
  const rule = harnessEfforts[harness];
  if (!rule || effort === null || !reaches(rule, model)) return null;
  const listed = rule.followsModel ? findModelEfforts(model) : undefined;
  if (listed?.efforts.length === 0) return null;
  const sent = listed
    ? fromModelEffort(nearestModelEffort(toModelEffort(effort), listed.efforts, listed.runsAs)!)
    : effort;
  if (sent === "ultracode") {
    if (harness === "codex") return codexTop(model);
    if (harness === "qwen-code") return qwenTop(model);
    // A model outside the table may refuse `max`.
    if (harness === "opencode" && !listed) return "xhigh";
  }
  // Kimi's own word for thinking without a depth.
  if (harness === "kimi-code" && listed?.onOff && sent !== "none") return "on";
  const at = REASONING_EFFORTS.indexOf(sent);
  const level = [...REASONING_EFFORTS.slice(at), ...REASONING_EFFORTS.slice(0, at).reverse()].find((e) => e in rule.tokens);
  return level === undefined ? null : (rule.tokens[level] ?? null);
}

/** One cell of the effort table: what a level does on a harness and model. */
export interface ReasoningCell {
  /** The pair takes exactly this level. */
  readonly offered: boolean;
  /** The token the harness process receives; `null` when nothing is sent. */
  readonly native: string | null;
  /**
   * The level the model runs at, by its vendor's name; `null` when no level reaches it and the
   * model's default holds. It differs from the level asked for wherever `offered` is false.
   */
  readonly upstream: ModelEffort | null;
}

const upstreamOf: Readonly<Record<string, ModelEffort>> = { off: "none", on: "high", ultra: "max" };

export function reasoningCell(
  harness: HarnessType,
  effort: ReasoningEffort,
  model?: string,
): ReasoningCell {
  const native = nativeReasoningControl(harness, effort, model);
  const listed = findModelEfforts(model);
  const rule = harnessEfforts[harness];
  const offered = rule !== undefined && effort in rule.tokens && reaches(rule, model)
    && (!listed || listed.efforts.includes(toModelEffort(effort)));
  if (native === null) return { offered, native, upstream: offered && effort === "none" ? "none" : null };
  const sent = upstreamOf[native] ?? (native as ModelEffort);
  return { offered, native, upstream: listed ? nearestModelEffort(sent, listed.efforts, listed.runsAs) : sent };
}
