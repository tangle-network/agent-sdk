import { z } from "zod";

/**
 * Harness identities accepted for new profiles and execution requests.
 * A deployment admits only the runners it implements.
 *
 * `cli-base` names router-backed execution without a full coding-agent harness.
 * `prime` is a distinct Pi-line fork. A shared identity does not assert protocol compatibility.
 */
export const harnessTypeSchema = z.enum([
  "claude-code",
  "nanoclaw",
  "codex",
  "opencode",
  "kimi-code",
  "pi",
  "prime",
  "gemini",
  "hermes",
  "openclaw",
  "amp",
  "factory-droids",
  "cursor",
  "grok",
  "nanocode",
  "exo",
  "acp",
  "cli-base",
  "github-copilot",
  "qwen-code",
  "deepseek-harness",
  "goose",
  "antigravity",
  "bionic",
]);

/** One declaration owns runtime validation and the compile-time vocabulary. */
export type HarnessType = z.infer<typeof harnessTypeSchema>;

/** Immutable evidence can retain an identity retired from new execution. */
export const recordedHarnessTypeSchema = z.enum([...harnessTypeSchema.options, "forge"]);
export type RecordedHarnessType = z.infer<typeof recordedHarnessTypeSchema>;

/** Command spellings resolve to canonical identities; authored profile schemas stay strict. */
export function resolveHarnessType(value: string): HarnessType | null {
  const parsed = harnessTypeSchema.safeParse(value === "claude" ? "claude-code" : value === "kimi" ? "kimi-code" : value);
  return parsed.success ? parsed.data : null;
}

/**
 * The product name a person reads for each harness, such as "Claude Code" for `claude-code`.
 * Interfaces show this name and keep the identity for commands and records, so no client
 * keeps its own table. The record is total over recorded identities: a new identity needs a name.
 */
const HARNESS_DISPLAY_NAMES: Readonly<Record<RecordedHarnessType, string>> = Object.freeze({
  "claude-code": "Claude Code",
  nanoclaw: "NanoClaw",
  codex: "Codex",
  opencode: "OpenCode",
  "kimi-code": "Kimi Code",
  pi: "Pi",
  prime: "Prime",
  gemini: "Gemini CLI",
  hermes: "Hermes",
  openclaw: "OpenClaw",
  amp: "Amp",
  "factory-droids": "Factory Droids",
  cursor: "Cursor",
  grok: "Grok",
  nanocode: "Nanocode",
  exo: "Exo",
  acp: "ACP",
  "cli-base": "CLI base",
  "github-copilot": "GitHub Copilot CLI",
  "qwen-code": "Qwen Code",
  "deepseek-harness": "DeepSeek Harness",
  goose: "goose",
  antigravity: "Antigravity",
  bionic: "Bionic",
  forge: "Forge",
});

/** Returns the product name for a harness identity or command spelling, or the value itself when unrecognized. */
export function harnessDisplayName(value: string): string {
  const recorded = recordedHarnessTypeSchema.safeParse(resolveHarnessType(value) ?? value);
  return recorded.success ? HARNESS_DISPLAY_NAMES[recorded.data] : value;
}
