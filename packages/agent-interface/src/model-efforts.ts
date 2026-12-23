import type { ReasoningEffort } from "./agent-profile.js";

/**
 * Which reasoning levels each model takes, from its vendor's own documentation.
 *
 * One of the two tables behind every effort choice: `harnessEfforts` says what a coding agent
 * accepts, this one what the model behind it does. Pickers, launchers and the Router read both, so
 * no client keeps its own list.
 */

/** A level by the name vendors send it under. `max` is the portable `ultracode`. */
export type ModelEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const MODEL_EFFORTS: readonly ModelEffort[] = [
  "none", "minimal", "low", "medium", "high", "xhigh", "max",
];

export type ModelEffortFamily =
  | "claude" | "gpt" | "gemini" | "glm" | "kimi" | "deepseek" | "qwen" | "grok" | "minimax";

export interface ModelEffortRule {
  readonly family: ModelEffortFamily;
  /** Tested against the id without its provider path or `:variant`, in lower case. */
  readonly models: RegExp;
  /**
   * The levels the model tells apart, low to high. `none` means its thinking can be stopped,
   * whatever field the vendor stops it with. Empty: it takes no level.
   */
  readonly efforts: readonly ModelEffort[];
  /** Thinking is only on or off, with no depth: `high` stands for on. */
  readonly onOff?: true;
  /** Where the vendor itself runs a level it does not tell apart. Any other rounds up. */
  readonly runsAs?: Readonly<Partial<Record<ModelEffort, ModelEffort>>>;
  readonly source: string;
}

const range = (from: ModelEffort, to: ModelEffort): readonly ModelEffort[] =>
  MODEL_EFFORTS.slice(MODEL_EFFORTS.indexOf(from), MODEL_EFFORTS.indexOf(to) + 1);

const claude = {
  family: "claude",
  source: "https://platform.claude.com/docs/en/build-with-claude/effort",
} as const;
const gpt = {
  family: "gpt",
  source: "https://developers.openai.com/api/docs/guides/reasoning",
} as const;
const gemini = {
  family: "gemini",
  source: "https://ai.google.dev/gemini-api/docs/openai",
} as const;
const glm = {
  family: "glm",
  source: "https://docs.z.ai/guides/capabilities/thinking",
} as const;
const kimi = {
  family: "kimi",
  source: "https://platform.kimi.ai/docs/guide/use-thinking-mode",
} as const;
const deepseek = {
  family: "deepseek",
  source: "https://api-docs.deepseek.com/guides/thinking_mode",
} as const;
const qwen = {
  family: "qwen",
  source: "https://openrouter.ai/api/v1/models (reasoning.supported_efforts)",
} as const;
const grok = {
  family: "grok",
  source: "https://docs.grok.com/docs/guides/reasoning",
} as const;
const minimax = {
  family: "minimax",
  source: "https://platform.minimax.io/docs/guides/text-generation",
} as const;

/** Read 2026-12-22. The first match wins, so a narrower id stands above its family. */
export const modelEffortRules: readonly ModelEffortRule[] = [
  // Claude: `output_config.effort`; `none` is `thinking: {type: "disabled"}`. A model without
  // `xhigh` runs it as `high`, which is also what Claude Code does with it.
  { ...claude, models: /^claude-(?:opus-5|sonnet-5|haiku-5[.-]5|opus-4[.-][78])(?![.-]?\d(?!\d))/, efforts: ["none", ...range("low", "max")] },
  { ...claude, models: /^claude-(?:opus|sonnet|haiku|fable|mythos)-5(?!\d)/, efforts: range("low", "max") },
  { ...claude, models: /^claude-(?:opus|sonnet)-4[.-]6(?!\d)/, efforts: ["none", "low", "medium", "high", "max"], runsAs: { xhigh: "high" } },
  { ...claude, models: /^claude-mythos-preview/, efforts: ["low", "medium", "high", "max"], runsAs: { xhigh: "high" } },
  { ...claude, models: /^claude-opus-4[.-]5(?!\d)/, efforts: ["none", "low", "medium", "high"] },
  // Haiku 4.5, Sonnet 4.5 and older take a thinking budget and refuse `effort`.
  { ...claude, models: /^claude-(?:[23]|(?:opus|sonnet|haiku)-[34]|instant)/, efforts: [] },

  // GPT: `reasoning.effort`.
  { ...gpt, models: /^gpt-5-pro/, efforts: ["high"] },
  { ...gpt, models: /^gpt-5\.[2-5]-pro/, efforts: range("medium", "xhigh") },
  { ...gpt, models: /^gpt-6\.1-terra-pro/, efforts: range("low", "max") },
  { ...gpt, models: /^gpt-\d[.\d]*-chat/, efforts: [] },
  { ...gpt, models: /^gpt-6(?:\.\d+)?-astra/, efforts: range("low", "max") },
  { ...gpt, models: /^gpt-6\.(?:[23]|1-sol)/, efforts: range("low", "max") },
  { ...gpt, models: /^gpt-(?:6-(?:sol|luna)|6\.1-terra|5\.6)(?!\d)/, efforts: ["none", ...range("low", "max")] },
  { ...gpt, models: /^gpt-5\.(?:1-codex-max|[23]-codex)/, efforts: range("low", "xhigh") },
  { ...gpt, models: /^gpt-5\.[2-5](?!\d)/, efforts: ["none", ...range("low", "xhigh")] },
  { ...gpt, models: /^gpt-5\.1-codex/, efforts: range("low", "high") },
  { ...gpt, models: /^gpt-5\.1(?!\d)/, efforts: ["none", ...range("low", "high")] },
  { ...gpt, models: /^gpt-5-codex/, efforts: range("low", "high") },
  { ...gpt, models: /^gpt-5(?![.\d])/, efforts: range("minimal", "high") },
  { ...gpt, models: /^gpt-(?:3|4)/, efforts: [] },
  { ...gpt, models: /^o1-(?:preview|mini)/, efforts: [] },
  { ...gpt, models: /^o[134](?![a-z\d])/, efforts: range("low", "high") },

  // Gemini: `thinking_level`, a token budget on 2.5. Only 2.5 Flash stops thinking.
  { ...gemini, models: /^gemini-.*(?:image|tts|embedding|robotics|computer-use|live|audio)/, efforts: [] },
  { ...gemini, models: /^gemini-(?:4-)?helium/, efforts: range("minimal", "xhigh") },
  { ...gemini, models: /^gemini-4-(?:neon|hydrogen)/, efforts: range("low", "xhigh") },
  { ...gemini, models: /^gemini-3(?:\.[156])?-flash/, efforts: range("minimal", "high") },
  { ...gemini, models: /^gemini-(?:3|4)[.-]/, efforts: range("low", "high") },
  { ...gemini, models: /^gemini-2\.5-flash/, efforts: ["none", "low", "medium", "high"] },
  { ...gemini, models: /^gemini-2\.5-pro/, efforts: range("low", "high") },
  { ...gemini, models: /^gemini-[12]\./, efforts: [] },

  // GLM: `reasoning_effort` from 5.2; `thinking.type` alone before it.
  { ...glm, models: /^glm-(?:5[.p-][34](?!\d)|(?:flash-)?latest)/, efforts: ["low", "high", "max"] },
  { ...glm, models: /^glm-5[.p-]2(?!\d)/, efforts: ["none", "high", "max"], runsAs: { minimal: "none", low: "high", medium: "high", xhigh: "max" } },
  { ...glm, models: /^glm-4[.p-]7(?!\d)/, efforts: [] },
  { ...glm, models: /^glm-(?:4[.p-][56]|5)(?!\d)/, efforts: ["none", "high"], onOff: true },
  { ...glm, models: /^glm-[34]/, efforts: [] },

  // Kimi: `reasoning_effort` from K3, which always thinks; `thinking.type` on K2.5 and K2.6.
  { ...kimi, models: /^(?:kimi-)?k3[.p-]1/, efforts: ["low", "high", "max"], runsAs: { xhigh: "high" } },
  { ...kimi, models: /^(?:kimi-)?k3(?!\d)/, efforts: ["low", "high", "max"] },
  { ...kimi, models: /^(?:kimi-)?k2[.p-][56](?!\d)/, efforts: ["none", "high"], onOff: true },
  { ...kimi, models: /^(?:kimi-)?k2(?!\d)/, efforts: [] },

  // DeepSeek runs `medium` and `xhigh` as `high`.
  { ...deepseek, models: /^deepseek-(?:v4|flash|pro)/, efforts: ["none", "low", "high", "max"], runsAs: { minimal: "low", medium: "high", xhigh: "high" } },

  { ...qwen, models: /^qwen-?3\.8-max/, efforts: range("minimal", "xhigh") },
  { ...qwen, models: /^qwen-?3\.8-27b/, efforts: ["none", "low", "medium", "xhigh"] },
  { ...qwen, models: /^qwen-?3\.8-2\.4t/, efforts: ["low", "medium", "xhigh"] },
  { ...qwen, models: /^qwen-?3\.[5-8]/, efforts: ["none", "high"], onOff: true },

  // Grok: only 4.3 stops thinking; 4.5 runs `xhigh` as `high`.
  { ...grok, models: /^grok-4[.-](?:[67](?!\d)|20-multi-agent)/, efforts: range("low", "xhigh") },
  { ...grok, models: /^grok-4[.-]5(?!\d)/, efforts: range("low", "high") },
  { ...grok, models: /^grok-4[.-]3(?!\d)/, efforts: ["none", "low", "medium"] },
  { ...grok, models: /^grok-(?:[23]|4(?![.-][5-9])|code)/, efforts: [] },

  { ...minimax, models: /^minimax-m(?:4|3[.-]1)(?!\d)/, efforts: range("low", "max") },
  { ...minimax, models: /^minimax-m3(?!\d)/, efforts: ["none", "high"], onOff: true },
  { ...minimax, models: /^minimax-m[12]/, efforts: [] },
];

/** The rule for a model id in any spelling a client or the Router uses; undefined when none covers it. */
export function findModelEfforts(modelId: string | null | undefined): ModelEffortRule | undefined {
  const id = (modelId ?? "").trim().toLowerCase();
  const bare = id.slice(id.lastIndexOf("/") + 1).split(":")[0]!.replace(/^zai-(?=glm-)/u, "");
  return modelEffortRules.find((rule) => rule.models.test(bare));
}

/** The vendor's name for a portable level. */
export const toModelEffort = (effort: ReasoningEffort): ModelEffort =>
  effort === "ultracode" ? "max" : effort;

/** The portable name for a vendor level. */
export const fromModelEffort = (effort: ModelEffort): ReasoningEffort =>
  effort === "max" ? "ultracode" : effort;

/**
 * The listed level a request runs at: itself, else the vendor's own mapping, else the next one up,
 * else the highest. `null` when nothing is listed.
 */
export function nearestModelEffort(
  effort: ModelEffort,
  efforts: readonly ModelEffort[],
  runsAs: ModelEffortRule["runsAs"] = {},
): ModelEffort | null {
  if (efforts.includes(effort)) return effort;
  const mapped = runsAs[effort];
  if (mapped !== undefined && efforts.includes(mapped)) return mapped;
  const above = MODEL_EFFORTS.slice(MODEL_EFFORTS.indexOf(effort)).find((e) => efforts.includes(e));
  return above ?? MODEL_EFFORTS.filter((e) => efforts.includes(e)).at(-1) ?? null;
}
