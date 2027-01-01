import { boundedIdentifierSchema } from "./contract-limits.js";
import type { Observation } from "./environment-observation.js";
import type { TokenUsage } from "./execution-types.js";

/**
 * The newest execution whose whole token usage an environment handle measured.
 *
 * Providers report usage for one execution and never for the environment, so
 * this is what backs `modelUsage` in an environment observation. The record
 * lives with the handle: an environment rebuilt by id starts with none.
 */
export interface ExecutionUsageLog {
  /**
   * Record what one execution used so far.
   *
   * `"incomplete"`, or a usage with `tokensKnown: false`, withdraws what the
   * same execution measured before: a part of a total is not the total.
   * `undefined` says nothing about usage and changes nothing.
   */
  record(
    executionId: string | undefined,
    usage: TokenUsage | "incomplete" | undefined,
  ): void;
  /** The measurement, with its execution as the source, or why there is none. */
  observation(): Observation<TokenUsage>;
}

export function createExecutionUsageLog(): ExecutionUsageLog {
  let latest: { executionId: string; usage: TokenUsage; observedAt: string } | undefined;
  return {
    record(executionId, usage) {
      if (usage === undefined) return;
      // Usage that names no valid execution belongs to nobody.
      const id = boundedIdentifierSchema.safeParse(executionId);
      if (!id.success) return;
      if (usage === "incomplete" || usage.tokensKnown === false) {
        if (latest?.executionId === id.data) latest = undefined;
        return;
      }
      latest = {
        executionId: id.data,
        usage: { ...usage },
        observedAt: new Date().toISOString(),
      };
    },
    observation() {
      if (latest === undefined) {
        return {
          state: "unavailable",
          reason: "no execution measured its whole token usage through this environment handle",
        };
      }
      return {
        state: "known",
        value: { ...latest.usage },
        provenance: {
          origin: "reported",
          observedAt: latest.observedAt,
          source: latest.executionId,
        },
      };
    },
  };
}
