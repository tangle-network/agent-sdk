import type { ToolPart, ToolState } from "@tangle-network/agent-interface";
import type { AgentEnvironmentEvent } from "@tangle-network/agent-interface/environment-provider";
import {
  providerUsageFromOpenAi,
  safeJson,
  type toolCallsFromDelta,
  type toolResultsFromDelta,
} from "./wire.js";

/** Project the one-shot Bridge extension onto the same parts as native retained turns. */
export function createRetainedToolParts(sessionID: string, messageID: string) {
  const calls = new Map<string, { name?: string; args: string; input?: Record<string, unknown> }>();
  const idsByIndex = new Map<number, string>();
  const settled = new Set<string>();
  const update = (id: string, tool: string, state: ToolState): AgentEnvironmentEvent => {
    const part: ToolPart = { id, sessionID, messageID, type: "tool", callID: id, tool, state };
    return {
      type: "message.part.updated",
      data: { part },
      normalized: { type: "message.part.updated", part },
    };
  };
  return {
    calls(deltas: ReturnType<typeof toolCallsFromDelta>): AgentEnvironmentEvent[] {
      const events: AgentEnvironmentEvent[] = [];
      for (const delta of deltas) {
        const id = delta.id ?? idsByIndex.get(delta.index) ?? `${messageID}:tool:${delta.index}`;
        idsByIndex.set(delta.index, id);
        if (settled.has(id)) continue;
        const prior = calls.get(id);
        const name = prior?.name ?? delta.name;
        if (prior?.name && prior.input) continue;
        const args = (prior?.args ?? "") + (delta.arguments ?? "");
        // A name can arrive before the argument fragments. Publish each complete
        // object once, including {}, while the caller is still waiting for output.
        const input = prior?.input ?? (args.trimEnd().endsWith("}") ? providerUsageFromOpenAi(safeJson(args)) : undefined);
        calls.set(id, { name, args: input ? "" : args, input });
        if (name && input) events.push(update(id, name, { status: "running", input }));
        else if (name && prior?.name === undefined) events.push(update(id, name, { status: "pending", input: {} }));
      }
      return events;
    },
    results(deltas: ReturnType<typeof toolResultsFromDelta>): AgentEnvironmentEvent[] {
      const events: AgentEnvironmentEvent[] = [];
      for (const result of deltas) {
        const { id, name, status, output, error } = result;
        const call = calls.get(id);
        if (settled.has(id) || (call?.name !== undefined && call.name !== name)) continue;
        calls.delete(id);
        settled.add(id);
        // A resumed stream may start after the call frame. The result still attests its ID,
        // tool name and outcome, but does not attest an empty argument object or missing output.
        const input = call?.input;
        const attributes = {
          ...(input === undefined ? { argsCaptured: false } : {}),
          ...(output === undefined ? { outputCaptured: false } : {}),
          ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
        };
        const shared = {
          input: input ?? {},
          ...(Object.keys(attributes).length ? { metadata: attributes } : {}),
        };
        events.push(update(id, name, status === "completed"
          ? { ...shared, status, output: output ?? null }
          : { ...shared, status, ...(error === undefined ? {} : { error }), ...(output === undefined ? {} : { output }) }));
      }
      return events;
    },
  };
}
