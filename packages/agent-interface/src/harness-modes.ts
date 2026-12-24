import type { AgentProfile, ReasoningEffort } from "./agent-profile.js";
import type { HarnessType } from "./harness.js";
import { reasoningCell } from "./harness-efforts.js";
import { findModelEfforts } from "./model-efforts.js";

/**
 * Ways of working that one coding agent has beside its reasoning levels.
 *
 * Read from each CLI and its vendor's documentation at the version named here. A picker offers
 * these, a launcher turns one on through {@link withHarnessMode}, and both read this table.
 */
export interface HarnessModeRule {
  readonly id: HarnessMode;
  /** The one agent that has it. Choosing it means choosing this agent. */
  readonly harness: HarnessType;
  /** The agent's own name for it. */
  readonly label: string;
  readonly description: string;
  /** The flag or setting that turns it on, and the CLI version it was read from. */
  readonly control: string;
  readonly version: string;
  readonly source: string;
  /** The mode is this level of the agent, so a level carries it and no other field does. */
  readonly level?: ReasoningEffort;
  /** The agent sets its own thinking while this is on, so a chosen level does not run beside it. */
  readonly setsThinking: boolean;
  /** Whether the agent has it on this model. */
  readonly takes: (model: string) => boolean;
}

export const HARNESS_MODES = ["ultracode", "ultra", "persistent"] as const;
export type HarnessMode = (typeof HARNESS_MODES)[number];

const bareModel = (model: string) => model.slice(model.lastIndexOf("/") + 1).split(":")[0]!.toLowerCase();

export const harnessModes: readonly HarnessModeRule[] = [
  {
    id: "ultracode",
    harness: "claude-code",
    label: "Ultracode",
    description: "Splits big tasks among helpers and checks their work",
    control: '--settings {"ultracode":true}',
    version: "2.1.358",
    source: "https://code.claude.com/docs/en/model-config",
    setsThinking: false,
    // Claude Code has it on the Claude models that take `xhigh`.
    takes: (model) => {
      const rule = findModelEfforts(model);
      return rule?.family === "claude" && rule.efforts.includes("xhigh");
    },
  },
  {
    id: "ultra",
    harness: "codex",
    label: "Ultra",
    description: "Thinks hardest and hands parts of the task to helpers",
    control: "-c model_reasoning_effort=ultra",
    version: "0.180.0",
    source: "https://learn.chatgpt.com/docs/config-file/config-reference.md",
    level: "ultracode",
    setsThinking: true,
    takes: (model) => {
      const { offered, native } = reasoningCell("codex", "ultracode", model);
      return offered && native === "ultra";
    },
  },
  {
    id: "persistent",
    harness: "codex",
    label: "Persistent",
    description: "Keeps working on a long task until it is done",
    control: "-c model_reasoning_effort=persistent",
    version: "0.180.0",
    source: "https://learn.chatgpt.com/docs/long-running-work",
    setsThinking: true,
    // The one model Codex's own list gives this value.
    takes: (model) => bareModel(model) === "gpt-6.3-astra",
  },
];

/** The modes a model can run in, whichever agent has them. */
export function harnessModesFor(model: string | null | undefined): readonly HarnessModeRule[] {
  return model ? harnessModes.filter((mode) => mode.takes(model)) : [];
}

/**
 * This profile with the mode on, as the agent's own launcher reads it: `extensions[harness][mode]`,
 * or the level the mode is. `null` when this agent and model do not have it.
 */
export function withHarnessMode(
  profile: AgentProfile | undefined,
  harness: HarnessType,
  model: string,
  id: HarnessMode,
): AgentProfile | null {
  const mode = harnessModesFor(model).find((rule) => rule.id === id && rule.harness === harness);
  if (!mode) return null;
  if (mode.level) return { ...profile, model: { ...profile?.model, reasoningEffort: mode.level } };
  return {
    ...profile,
    extensions: {
      ...profile?.extensions,
      [harness]: { ...profile?.extensions?.[harness], [id]: true },
    },
  };
}
