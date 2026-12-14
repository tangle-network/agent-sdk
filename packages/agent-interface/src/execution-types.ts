import type { AgentExecutionOutcome, PlanContinuation } from "./plan.js";
import type { InputPart } from "./parts.js";
import type { ProviderConfig } from "./provider-config.js";
import type { InteractionExecutionBinding } from "./interaction-envelope.js";
import type { RequestedInteractions } from "./interaction-permissions.js";
import { z } from "zod";

export type ToolInvocation = {
  toolName: string;
  input: unknown;
  result?: unknown;
  isError?: boolean;
};

/**
 * What is known about what a usage cost.
 * - `known`: `cost` is the amount billed for it.
 * - `estimated`: `estimatedCost` is a price worked out from the token counts and a rate table.
 *   Nobody was billed that amount; a subscription seat, for one, is not billed per token. Show it
 *   as an estimate and keep it out of billed totals and budgets.
 * - `unknown`: neither is available.
 */
export type TokenUsageCostStatus = "known" | "estimated" | "unknown";

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  reasoningTokens?: number;
  /** Billed cost in USD. Never an estimate: that is `estimatedCost`. */
  cost?: number;
  /**
   * What is known about the cost. A producer that sets it keeps the three in step: `known` with
   * `cost`, `estimated` with `estimatedCost` and no `cost`, `unknown` with neither. Absent, as
   * every earlier producer sends it, reads as `known` when `cost` is present and `unknown`
   * otherwise; `tokenUsageCostStatus` answers for both.
   */
  costStatus?: TokenUsageCostStatus;
  /** Estimated cost in USD. Present only with `costStatus: "estimated"`. Not a charge. */
  estimatedCost?: number;
  /**
   * `false` when the counters above are not a measurement: the turn's usage or
   * its baseline was not observed, so a budget must not read them as spend.
   * Absent means the counters are measured.
   */
  tokensKnown?: false;
};

export const TokenUsageSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative().optional(),
  cacheReadInputTokens: z.number().int().nonnegative().optional(),
  cacheCreationInputTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  cost: z.number().finite().nonnegative().optional(),
  costStatus: z.enum(["known", "estimated", "unknown"]).optional(),
  estimatedCost: z.number().finite().nonnegative().optional(),
  tokensKnown: z.literal(false).optional(),
}) satisfies z.ZodType<TokenUsage>;

/** The cost status of a usage, from a producer that sets it or from one that predates it. */
export function tokenUsageCostStatus(usage: TokenUsage | undefined): TokenUsageCostStatus {
  if (usage?.costStatus !== undefined) return usage.costStatus;
  return usage?.cost === undefined ? "unknown" : "known";
}

export type ExecutionTiming = {
  startedAt: number;
  completedAt: number;
  durationMs: number;
};

export type AgentExecutionInput = {
  message?: string;
  parts?: InputPart[];
  systemPrompt: string;
  userId?: string;
  traceId?: string;
  sessionId?: string;
  /** Exact run coordinates required when this turn can emit interactions. */
  interactionBinding?: InteractionExecutionBinding;
  /** Interaction kinds the provider may originate for this turn. */
  interactions?: RequestedInteractions;
  workspaceRoot?: string;
  abortSignal?: AbortSignal;
  headers?: Record<string, string>;
  model?: ProviderConfig["model"];
  turnId?: string;
  planContinuation?: PlanContinuation;
};

export type AgentExecutionResult = {
  outcome: AgentExecutionOutcome;
  text: string;
  toolInvocations: ToolInvocation[];
  reasoning?: string[];
  sessionId?: string;
  metadata?: Record<string, unknown>;
  tokenUsage?: TokenUsage;
  timing?: ExecutionTiming;
};
