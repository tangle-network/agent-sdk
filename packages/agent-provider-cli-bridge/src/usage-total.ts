import type { AgentEnvironmentEvent } from "@tangle-network/agent-interface/environment-provider";
import type { TokenUsage } from "@tangle-network/agent-interface";
import { finiteNonNegativeNumber, providerUsageFromOpenAi as recordValue, usageFromOpenAi } from "./wire.js";

type WireUsage = Record<string, unknown>;

const TOKEN_FIELDS = ["prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "total_tokens",
  "fresh_input_tokens", "cache_read_input_tokens", "cache_write_input_tokens", "cache_creation_input_tokens", "reasoning_tokens"];
const hasTokenReceipt = (usage: WireUsage): boolean =>
  TOKEN_FIELDS.some(key => key in usage) || "estimated" in usage;

/** One execution's receipts, added up the same way for a live reading, a result, and a replay. */
export interface CliBridgeUsageTotal {
  /** Add the receipt this event carries. False when it carries none. */
  add(event: AgentEnvironmentEvent): boolean;
  /** The counters as the Bridge names them, and only those that every receipt reported. */
  readonly wire: WireUsage | undefined;
  /** The same total under the portable names. Absent when input or output is not covered. */
  readonly usage: TokenUsage | undefined;
}

export function createCliBridgeUsageTotal(): CliBridgeUsageTotal {
  let wire: WireUsage | undefined;
  let tokensSeen = false;
  return {
    add(event) {
      const next = wireUsageFromEvent(event);
      if (next === undefined) return false;
      wire = foldWireUsage(wire, next, event.usageMode, tokensSeen);
      tokensSeen = event.usageMode === "cumulative"
        ? hasTokenReceipt(next) : tokensSeen || hasTokenReceipt(next);
      return true;
    },
    get wire() {
      return wire;
    },
    get usage() {
      return usageFromOpenAi(wire);
    },
  };
}

/** Whether a receipt speaks of tokens without measuring both the input and the output. */
export function lacksTokenMeasurement(wire: WireUsage | undefined): boolean {
  if (wire === undefined || !hasTokenReceipt(wire)) return false;
  const usage = usageFromOpenAi(wire);
  return usage === undefined || usage.tokensKnown === false;
}

/**
 * The receipt inside a retained runner's own usage event.
 *
 * The Bridge sends the counters under its HTTP names beside the portable ones. An earlier Bridge
 * sent the portable ones alone. The HTTP form also holds the counters of a partial receipt.
 */
export function wireUsageFromNativeEvent(value: unknown): WireUsage | undefined {
  const event = recordValue(value);
  if (event?.type !== "usage") return undefined;
  const data = recordValue(event.data);
  const receipt = recordValue(recordValue(event.providerEvent)?.usage)
    ?? recordValue(event.usage) ?? recordValue(data?.usage);
  if (receipt === undefined) return undefined;
  const wire = "inputTokens" in receipt || "outputTokens" in receipt ? wireUsage(receipt) : receipt;
  // A retained session names the runner's own price for a result beside the counters.
  const estimate = finiteNonNegativeNumber(data?.estimatedCostUsd);
  return estimate === undefined || wire.cost !== undefined
    ? wire : { ...wire, estimated_cost: estimate, cost_known: false };
}

function wireUsageFromEvent(event: AgentEnvironmentEvent): WireUsage | undefined {
  return recordValue(recordValue(event.providerEvent)?.usage)
    ?? (event.normalized?.type === "raw" ? wireUsageFromNativeEvent(event.normalized.event) : undefined)
    ?? (event.usage === undefined ? undefined : wireUsage({ ...event.usage }));
}

/** Portable counters under the Bridge's HTTP names. */
function wireUsage(usage: Record<string, unknown>): WireUsage {
  return Object.fromEntries(Object.entries({
    prompt_tokens: usage.inputTokens,
    completion_tokens: usage.outputTokens,
    total_tokens: usage.totalTokens,
    cache_read_input_tokens: usage.cacheReadInputTokens,
    cache_write_input_tokens: usage.cacheCreationInputTokens,
    reasoning_tokens: usage.reasoningTokens,
    cost: usage.cost,
    cost_known: usage.cost === undefined ? undefined : true,
    estimated_cost: usage.estimatedCost,
    estimated: usage.tokensKnown === false ? true : undefined,
  }).filter(([, value]) => value !== undefined));
}

/** Coverage lives outside the bounded event ring: a later delta cannot fill an earlier omission. */
function foldWireUsage(
  current: WireUsage | undefined,
  next: WireUsage,
  mode: AgentEnvironmentEvent["usageMode"],
  hasPriorTokens: boolean,
): WireUsage {
  if (!current || mode === "cumulative") return { ...next };
  const folded = { ...current, ...next };
  if (hasTokenReceipt(next)) {
    for (const key of [...TOKEN_FIELDS, "model_requests"]) {
      const value = next[key], prior = current[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 &&
        (!hasPriorTokens || (typeof prior === "number" && Number.isSafeInteger(prior) && prior >= 0))) {
        const count = value + (hasPriorTokens ? prior as number : 0);
        if (Number.isSafeInteger(count)) { folded[key] = count; continue; }
      }
      delete folded[key];
    }
    const estimated = current.estimated === true || next.estimated === true ? true :
      next.estimated === false && (!hasPriorTokens || current.estimated === false) ? false : undefined;
    if (estimated === undefined) delete folded.estimated;
    else folded.estimated = estimated;
  }
  if (next.cost_scope !== "total") {
    // Billed amounts add up to a billed amount. One estimate among the parts makes the total an
    // estimate, and a part with neither leaves the total unknown.
    // A cost counts as billed unless the Bridge says otherwise: earlier ones sent no `cost_known`.
    const parts = [current, next];
    const billedCost = (part: WireUsage) => part.cost_known === false ? undefined : part.cost;
    const billed = sumOf(parts.map(billedCost));
    const priced = sumOf(parts.map(part => part.estimated_cost ?? billedCost(part)));
    delete folded.cost;
    delete folded.estimated_cost;
    folded.cost_known = billed !== undefined;
    if (billed !== undefined) folded.cost = billed;
    else if (priced !== undefined) folded.estimated_cost = priced;
  }
  return folded;
}

function sumOf(values: readonly unknown[]): number | undefined {
  let sum = 0;
  for (const value of values) {
    if (typeof value !== "number") return undefined;
    sum += value;
  }
  return sum;
}
