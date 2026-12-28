import type { NativeSessionObservedEvent } from "./native-session-event.js";
import type { TokenUsage } from "./execution-types.js";
import type { InteractionRequest } from "./interaction.js";
import type { DurablePlan } from "./plan.js";
import type { Part } from "./parts.js";

export type MessagePartUpdatedEvent = {
  type: "message.part.updated";
  part: Part;
  delta?: string;
};

export type StreamStatus =
  | "started"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";

export type ChildTaskStatus =
  | "started"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * One observed update of a provider-native child task: a subagent, worker, or
 * delegated task that the runner started inside the same run.
 *
 * Identity rules:
 * - `childId` is the provider's stable identifier for the child task. Every
 *   update of one child repeats the same `childId`. A provider that cannot
 *   report a stable `childId` emits no `child-task` event.
 * - A classified background.id and child-task.childId name the same row within
 *   the owning session. Merge their evidence by id, including across resume.
 * - `parentChildId` names the parent child task. It is absent when the parent
 *   is the run itself.
 * - `sourceEventId` is the provider's identifier for this exact update. Two
 *   events with the same `sourceEventId` are the same update, so a consumer
 *   applies the first and ignores the rest during replay or reconnect.
 * - Identity never depends on `raw`. `raw` is an opaque, bounded copy of
 *   provider fields that have no canonical position.
 *
 * Certainty rules:
 * - `time.ended` and `terminalReason` are present only with a terminal status
 *   (`completed`, `failed`, `cancelled`).
 * - `time.updated` and `time.ended` are never earlier than `time.started`, if there is one.
 * - The same child can run again after its end.
 *
 * Dedupe example for a consumer that rebuilds the child tree from a replayed
 * stream. Live and replayed streams produce the same tree because identity
 * comes only from `childId`, `parentChildId`, and `sourceEventId`:
 *
 * ```ts
 * const terminal = new Set<ChildTaskStatus>(["completed", "failed", "cancelled"]);
 * const applied = new Set<string>();
 * const children = new Map<string, ChildTaskEvent>();
 * for (const event of events) {
 *   if (event.type !== "child-task") continue;
 *   if (applied.has(event.sourceEventId)) continue;
 *   applied.add(event.sourceEventId);
 *   const previous = children.get(event.childId);
 *   const reactivated = previous && terminal.has(previous.status) && !terminal.has(event.status);
 *   const knownStart = reactivated ? undefined : previous?.time.started;
 *   children.set(event.childId, event.time.started === undefined && knownStart !== undefined
 *     ? { ...event, time: { ...event.time, started: knownStart } }
 *     : event);
 * }
 * ```
 */
export type ChildTaskEvent = {
  type: "child-task";
  childId: string;
  parentChildId?: string;
  status: ChildTaskStatus;
  title?: string;
  /** Epoch milliseconds reported by the provider. */
  time: { started?: number; updated: number; ended?: number };
  /** Runner that executes the child, for example `claude-code`. */
  runner?: string;
  model?: string;
  usage?: TokenUsage;
  terminalReason?: string;
  sourceEventId: string;
  raw?: Record<string, unknown>;
};

/** How much of the run a `usage` event counts. */
export type UsageScope = "call" | "turn" | "session";

/**
 * Token usage a driver read from the harness while the run was live.
 *
 * Every counter is the harness's own number. A counter the harness did not
 * report is absent, never zero, so a consumer can tell "none" from "unknown".
 * `scope` says what the counters cover: one model call, the whole turn, or
 * the session so far. Usage is never estimated; a producer that only has an
 * estimate emits no `usage` event.
 */
export type UsageEvent = {
  type: "usage";
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  /** Billed cost in USD as the harness reported it. */
  costUsd?: number;
  scope: UsageScope;
  estimated: false;
};

export type TodoStatus = "pending" | "in_progress" | "completed";

export type TodoItem = {
  id: string;
  text: string;
  status: TodoStatus;
};

/**
 * The agent's whole todo list as it stands now. Each event replaces the
 * previous list; items keep their `id` across events.
 */
export type TodoEvent = {
  type: "todo";
  items: TodoItem[];
};

/** The harness started or finished compacting the session's context. */
export type CompactionEvent = {
  type: "compaction";
  phase: "started" | "completed";
  /** The harness's summary of the compacted context, when it reports one. */
  summary?: string;
};

/**
 * One observed update of work the harness runs in the background of the
 * session, such as a background shell or a detached task. Every update of
 * one piece of work repeats the same `id`. `kind` and `status` are the
 * harness's own words. Classified background jobs continue on this stream
 * through their terminal update. inSession
 * overrides the reporting session for row identity.
 */
export type BackgroundEvent = {
  child?: {
    kind: "subagent" | "workflow" | "shell";
    parent?: { kind: "session" | "child"; id: string };
    name?: string;
    model?: string;
    inSession?: string;
    turnId?: string;
    /** The observer lost contact. Status is the last confirmed native state. */
    unobserved?: true;
    sourceEventId?: string;
    time?: { started?: number; updated?: number; ended?: number };
  };
  toolCallId?: string;
  type: "background";
  id: string;
  kind: string;
  status: string;
};

export type StreamEvent =
  | NativeSessionObservedEvent
  | MessagePartUpdatedEvent
  | {
      type: "tool-heartbeat";
      toolName: string;
      partId: string;
      elapsedMs: number;
    }
  | {
      type: "tool-slow";
      toolName: string;
      partId: string;
      elapsedMs: number;
      thresholdMs: number;
    }
  | {
      type: "model-processing";
      phase: "tool-result" | "generating" | "thinking";
      toolName?: string;
      elapsedMs?: number;
    }
  | {
      type: "status";
      status: StreamStatus;
      detail?: string;
    }
  | {
      type: "warning";
      code: string;
      message: string;
    }
  | {
      type: "raw";
      backend: string;
      event: unknown;
    }
  | {
      type: "session.updated";
      sessionId: string;
      title?: string;
      time?: { created?: number; updated?: number };
    }
  | {
      type: "interaction";
      request: InteractionRequest;
    }
  | {
      type: "interaction.cancel";
      id: string;
      reason?: string;
    }
  | {
      type: "plan.submitted";
      plan: DurablePlan;
    }
  | ChildTaskEvent
  | UsageEvent
  | TodoEvent
  | CompactionEvent
  | BackgroundEvent;
