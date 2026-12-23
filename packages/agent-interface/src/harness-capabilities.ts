import {
  type AgentProfileSystemPromptCapability,
  REASONING_EFFORTS,
  type ReasoningEffort,
} from "./agent-profile.js";
import { resolveHarnessType, type HarnessType } from "./harness.js";
import { harnessHonorsEffort, harnessReasoningEfforts } from "./harness-efforts.js";

export * from "./harness-efforts.js";
export * from "./model-efforts.js";

/** Canonical harness/model, effort and prompt controls. Model-specific capability comes from the serving catalog. */

/** low → high. `none` = thinking off; `ultracode` = max (claude-code mode). */
export const reasoningLadder: readonly ReasoningEffort[] = REASONING_EFFORTS;

/** A command's model selector, before account or serving-catalog resolution. */
export interface SeatSpec {
  readonly harness: HarnessType;
  readonly model: string;
  readonly provider: string | null;
  readonly reasoningEffort?: ReasoningEffort;
}

export class SeatSpecError extends Error {
  constructor(readonly code: "SEAT_SYNTAX" | "UNKNOWN_HARNESS" | "SEAT_EFFORT_UNSUPPORTED" | "MODEL_PROVIDER_MISMATCH", message: string) {
    super(message);
    this.name = "SeatSpecError";
  }
}

/** Parse harness/model[@effort] without credentials, account selection or model substitution. */
export function parseSeatSpec(value: string): SeatSpec {
  const match = /^([^/\s@]+)\/([^/\s@][^\s@]*)(?:@([^\s@]+))?$/u.exec(value);
  if (!match || /[\u0000-\u001f\u007f]/u.test(value) || match[2].split("/").some((part) => !part)) throw new SeatSpecError("SEAT_SYNTAX", "Expected harness/model[@effort]");
  const [, name, model, effort] = match;
  const harness = resolveHarnessType(name);
  if (!harness) throw new SeatSpecError("UNKNOWN_HARNESS", `Unknown harness '${name}'`);
  if (effort !== undefined && !REASONING_EFFORTS.includes(effort as ReasoningEffort))
    throw new SeatSpecError("SEAT_SYNTAX", `Unknown reasoning effort '${effort}'; use ${REASONING_EFFORTS.join(", ")}`);
  const reasoningEffort = effort as ReasoningEffort | undefined;
  if (reasoningEffort !== undefined && (!harnessHonorsEffort(harness) || !harnessReasoningEfforts(harness).includes(reasoningEffort)))
    throw new SeatSpecError("SEAT_EFFORT_UNSUPPORTED", `Harness ${harness} cannot honor reasoning effort '${reasoningEffort}'`);
  const support = harnessModelSupport(harness, model, { reasoningEffort });
  if (!support.supported) throw new SeatSpecError("MODEL_PROVIDER_MISMATCH", support.message);
  return { harness, model, provider: support.provider, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}

/** Preserve the authored model and distinguish inherited effort from explicit none. */
export function formatSeatSpec(seat: Pick<SeatSpec, "harness" | "model" | "reasoningEffort">): string {
  const value = `${seat.harness}/${seat.model}${seat.reasoningEffort === undefined ? "" : `@${seat.reasoningEffort}`}`;
  parseSeatSpec(value);
  return value;
}

// ── Harness ↔ model compatibility ────────────────────────────────────────────

/**
 * The harness that natively speaks a vendor's models. A model of that vendor adopts it when the
 * caller names no harness ({@link preferredHarnessForModel}), and a locked harness handed such a
 * model switches to it ({@link snapHarnessToModel}). It is not a restriction: `claude-code` and
 * `codex` also run other providers' models through the router.
 */
const vendorHarness: Readonly<Record<string, HarnessType>> = {
  anthropic: "claude-code",
  openai: "codex",
  moonshot: "kimi-code",
};

/** Provider prefix of a canonical model id (`anthropic/claude-…` → `anthropic`), or null. */
export function modelProvider(modelId: string): string | null {
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash) : null;
}

/**
 * Model families whose bare ids belong to one provider. The Router catalog serves most ids without a
 * prefix (`claude-sonnet-5-5`, `gpt-5.5`, `glm-5.3`) and names the provider beside them, so a check
 * that read every bare id as "any provider" offered `claude-code` with `glm-5.3`.
 */
const bareModelFamilyProviders: readonly (readonly [RegExp, string])[] = [
  [/^claude-/, "anthropic"],
  [/^(gpt-|chatgpt-|codex-|o\d+(-|$))/, "openai"],
  [/^(kimi-|moonshot-)/, "moonshot"],
  [/^gemini-/, "google"],
  [/^glm-/, "zai"],
  [/^deepseek-/, "deepseek"],
  [/^grok-/, "xai"],
];

/**
 * The provider a model id belongs to: its explicit prefix, else the provider of its bare-id family
 * (`claude-sonnet-5-5` → `anthropic`). `null` for an id outside every family, such as the `default`
 * sentinel, whose provider only the serving harness knows.
 */
export function resolveModelProvider(modelId: string): string | null {
  const explicit = modelProvider(modelId);
  if (explicit) return explicit;
  const id = modelId.trim().toLowerCase();
  for (const [family, provider] of bareModelFamilyProviders) {
    if (family.test(id)) return provider;
  }
  return null;
}

/** Always `null`: every harness is router-backed (Claude Code and Codex translate non-vendor models;
 *  Kimi Code's managed provider sends chat completions to the Router). Credentials are not modeled. */
export function harnessProviders(_harness: HarnessType): readonly string[] | null {
  return null;
}

/** A harness × model pair that a production run measured to fail at its first model call. */
export interface HarnessModelExclusion {
  readonly harness: HarnessType;
  /** Canonical `provider/model` ids the measurement covers. */
  readonly models: RegExp;
  /**
   * The failure needs a reasoning effort above `none`: the harness sends the rejected control only
   * then, so the same pair without a reasoning effort is not excluded.
   */
  readonly onlyWithReasoningEffort: boolean;
  /** What the provider rejected, and why the harness triggers it. */
  readonly reason: string;
  /** ISO date of the production measurement. */
  readonly measuredOn: string;
  /** Where the measurement is recorded. */
  readonly evidence: string;
}

const SANDBOX_HARNESS_MATRIX_EVIDENCE =
  "https://github.com/tangle-network/agent-container/issues/9382";

/**
 * Pairs a router-backed harness cannot run, measured on production with the Router credential: one
 * prompt per pair, profile reasoning effort `medium` (2026-10-05). The same run passed pi with
 * `openai/gpt-5.5` and `zai/glm-5.3`, and opencode with every model listed here. Pairs not listed
 * were not measured to fail. An entry is removed when its harness adapter or the Router is fixed and
 * the pair passes a new production measurement.
 *
 * pi's chat-completions client (pi-ai 0.85.1) marks a model as reasoning only when the profile asks
 * for a reasoning effort, and only a reasoning model is sent the `developer` role and
 * `reasoning_effort`; that is why every entry needs a reasoning effort.
 */
export const harnessModelExclusions: readonly HarnessModelExclusion[] = [
  {
    harness: "pi",
    models: /^anthropic\//,
    onlyWithReasoningEffort: true,
    reason:
      'the Router\'s chat-completions route for Anthropic models rejects the "developer" role pi sends ' +
      'to a reasoning model (400 Unexpected role "developer")',
    measuredOn: "2026-10-05",
    evidence: SANDBOX_HARNESS_MATRIX_EVIDENCE,
  },
  {
    harness: "pi",
    models: /^openai\/gpt-5\.6-luna$/,
    onlyWithReasoningEffort: true,
    reason:
      "OpenAI does not accept function tools together with reasoning_effort for this model on " +
      "/v1/chat/completions, the only route pi speaks",
    measuredOn: "2026-10-05",
    evidence: SANDBOX_HARNESS_MATRIX_EVIDENCE,
  },
];

/** The answer to "can this harness run this model", with the refusal a caller can show as-is. */
export type HarnessModelSupport =
  | {
      readonly supported: true;
      /** Canonical `provider/model` id when the provider resolved, else the id as given. */
      readonly model: string;
      readonly provider: string | null;
    }
  | {
      readonly supported: false;
      readonly model: string;
      readonly provider: string | null;
      /** The measurement behind a refusal of a router-backed pair. */
      readonly exclusion?: HarnessModelExclusion;
      /** One sentence naming the harness, the model and the reason. */
      readonly message: string;
    };

export interface HarnessModelSupportOptions {
  /** The run's reasoning effort; `null`, `undefined` and `none` all mean no reasoning effort. */
  readonly reasoningEffort?: ReasoningEffort | null;
}

/**
 * Whether a harness can run a model, and why not. A bare id resolves its provider through
 * {@link resolveModelProvider}; an id whose provider cannot be resolved (a sentinel like `default`)
 * is left to the harness, because its provider only the serving harness knows. Only the measured
 * {@link harnessModelExclusions} are refused.
 */
export function harnessModelSupport(
  harness: HarnessType,
  modelId: string,
  options: HarnessModelSupportOptions = {},
): HarnessModelSupport {
  const trimmed = modelId.trim();
  const provider = resolveModelProvider(trimmed);
  const model =
    provider !== null && modelProvider(trimmed) === null
      ? `${provider}/${trimmed}`
      : trimmed;
  if (provider === null) return { supported: true, model, provider };

  const reasoning =
    options.reasoningEffort !== undefined &&
    options.reasoningEffort !== null &&
    options.reasoningEffort !== "none";
  const exclusion = harnessModelExclusions.find(
    (entry) =>
      entry.harness === harness &&
      entry.models.test(model) &&
      (!entry.onlyWithReasoningEffort || reasoning),
  );
  if (exclusion) {
    return {
      supported: false,
      model,
      provider,
      exclusion,
      message:
        `Harness ${harness} cannot run ${model}` +
        (exclusion.onlyWithReasoningEffort ? " with a reasoning effort" : "") +
        `: ${exclusion.reason} (measured ${exclusion.measuredOn}, ${exclusion.evidence}). ` +
        (exclusion.onlyWithReasoningEffort
          ? "Remove model.reasoningEffort, or choose another harness or model."
          : "Choose another harness or model."),
    };
  }
  return { supported: true, model, provider };
}

/**
 * Whether a harness can run a model; {@link harnessModelSupport} gives the reason when it cannot.
 */
export function harnessSupportsModel(
  harness: HarnessType,
  modelId: string,
  options?: HarnessModelSupportOptions,
): boolean {
  return harnessModelSupport(harness, modelId, options).supported;
}

/** The harness a vendor's model adopts when the caller names none (`anthropic` → `claude-code`,
 *  `openai` → `codex`, `moonshot` → `kimi-code`); `null` when any router-backed harness will do. */
export function preferredHarnessForModel(modelId: string): HarnessType | null {
  const provider = resolveModelProvider(modelId);
  return provider ? (vendorHarness[provider] ?? null) : null;
}

// ── Harness ↔ model snapping (catalog-aware) ─────────────────────────────────

/**
 * Keep `modelId` when the harness can run it; otherwise return the first compatible id in
 * `candidateIds`. When nothing in the candidate list fits, the original id is returned unchanged
 * so the caller sees the incompatibility instead of a silent wrong substitution. `candidateIds` are
 * canonical ("provider/model") ids — the caller maps its own catalog shape down to ids, keeping
 * this layer catalog-agnostic.
 */
export function snapModelToHarness(
  harness: HarnessType,
  modelId: string,
  candidateIds: readonly string[],
): string {
  if (harnessSupportsModel(harness, modelId)) return modelId;
  return candidateIds.find((id) => harnessSupportsModel(harness, id)) ?? modelId;
}

/**
 * Keep the harness when it can run `modelId`; otherwise return the model's native harness
 * ({@link vendorHarness}), falling back to the router-backed `opencode` for everything else.
 */
export function snapHarnessToModel(
  harness: HarnessType,
  modelId: string,
): HarnessType {
  if (harnessSupportsModel(harness, modelId)) return harness;
  return preferredHarnessForModel(modelId) ?? "opencode";
}

// ── Per-turn selector support (does the harness honor the chat pickers?) ──────

/**
 * Harnesses whose runner DROPS a per-turn model — grounded in the cli-bridge adapter audit, NOT a
 * guess: `amp` (own agent picks the model), `openclaw` (dispatcher routes by its own config) and
 * `nanoclaw` (socket-bridge runner is config/env-driven).
 * A picker uses this and {@link harnessHonorsEffort} to trim or mark harnesses up front, so a user's
 * model or effort choice is never silently ignored.
 */
const harnessIgnoresModel: ReadonlySet<HarnessType> = new Set([
  "amp",
  "openclaw",
  "nanoclaw",
]);

/** Whether the harness's runner honors a per-turn MODEL override (vs. picking the model itself). */
export function harnessHonorsModel(harness: HarnessType): boolean {
  return !harnessIgnoresModel.has(harness);
}

/** Whether the harness honors BOTH chat selectors — i.e. the model and effort pickers are live. */
export function harnessHonorsSelectors(harness: HarnessType): boolean {
  return harnessHonorsModel(harness) && harnessHonorsEffort(harness);
}

// ── System-prompt intents (which prompt channel the harness actually owns) ────

/**
 * The system-prompt intents a harness's own controls can execute, measured by reading the request
 * each installed CLI sends — NOT taken from its help text:
 *
 *   - claude-code 2.1.222 and pi 0.83.0 own both. `--system-prompt` drops the built-in prompt from
 *     the request (27,673 B → the caller's bytes on claude-code, 2,582 B → the caller's on pi);
 *     `--append-system-prompt` leaves it in place and adds the caller's text after it.
 *   - codex 0.146.0 owns replacement only: the `model_instructions_file` config key becomes the
 *     request's entire instructions text. It has no additive control — its AGENTS.md lands in a
 *     developer/user message, not the system channel.
 *   - gemini 0.26.0 owns replacement only: `.gemini/system.md` under `GEMINI_SYSTEM_MD=1` replaces
 *     the base prompt. Its one additive path is GEMINI.md memory, which IS the `instructions`
 *     surface, so an addition lowered there would be byte-indistinguishable from `instructions`.
 *   - OpenCode 1.19.6 reads the primary prompt selected by `default_agent` and adds
 *     each file in `instructions[]` once. The two settings also work together.
 *
 * Every other harness owns NEITHER, including the ones whose prompt path is a `role: "system"` chat
 * message: that message is flattened into the user turn before the CLI sees it, so it is not a
 * system-prompt channel at all — honoring an intent through it would put the caller's text in
 * ordinary user content while the harness's own prompt ran unchanged. A harness with no entry
 * refuses both, so one added later cannot inherit a capability by omission.
 */
const harnessSystemPromptControls: Partial<
  Record<HarnessType, AgentProfileSystemPromptCapability>
> = {
  "claude-code": { replace: true, append: true },
  pi: { replace: true, append: true },
  prime: { replace: true, append: true },
  codex: { replace: true, append: false },
  gemini: { replace: true, append: false },
  opencode: { replace: true, append: true },
};

const noSystemPromptControls: AgentProfileSystemPromptCapability = {
  replace: false,
  append: false,
};

/**
 * Prompt controls delivered through the workspace. Executors that choose their own
 * agent must bind its prompt and preserve additions when they override workspace config.
 * An unknown harness cannot promise either control.
 */
export function harnessSystemPromptIntents(
  harness: HarnessType | undefined,
): AgentProfileSystemPromptCapability {
  if (!harness) return noSystemPromptControls;
  return harnessSystemPromptControls[harness] ?? noSystemPromptControls;
}
