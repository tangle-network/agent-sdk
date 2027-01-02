import { createHash } from "node:crypto";
import {
  canonicalCandidateDigest,
  type AgentExactRunControlRef,
} from "@tangle-network/agent-interface";
import type { AgentEnvironmentEvent } from "@tangle-network/agent-interface/environment-provider";
import { describe, expect, it } from "vitest";
import { cliBridgeEnvironmentId } from "./environment-identity.js";
import {
  CliBridgeRunEndUnprovenError,
  CliBridgeSessionCloseUnprovenError,
  closeExactCliBridgeSession,
  createCliBridgeProvider,
  defaultCliBridgeCapabilities,
} from "./index.js";

// A Bridge answers `{ terminal: true, status: "unknown" }` for a run whose runner it lost: nothing
// more will come of the run, and nobody saw its agent stop.

const baseUrl = "http://bridge.local";
const digest = (value: string): `sha256:${string}` =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

const run: AgentExactRunControlRef = {
  runId: "run-1",
  provider: "cli-bridge",
  environmentId: cliBridgeEnvironmentId(
    { model: "opencode/model" },
    digest("environment-create-1"),
    "environment-1",
  ),
  sessionId: "session-1",
  executionId: "run-1",
  requestDigest: digest("run-1"),
};

const cancelledFrame = `id: 1\ndata: ${JSON.stringify({
  error: { type: "run_cancelled", message: "cancelled" },
})}\n\n`;

const runAnswer = (control: AgentExactRunControlRef, status: string): Response =>
  Response.json({ ...control, id: control.runId, status, terminal: true });

const runHeaders = (control: AgentExactRunControlRef): HeadersInit => ({
  "content-type": "text/event-stream",
  "x-run-id": control.runId,
  "x-run-request-digest": control.requestDigest,
  "x-run-provider": control.provider,
  "x-run-environment-id": control.environmentId,
  "x-run-session-id": control.sessionId,
  "x-run-execution-id": control.executionId,
});

describe("a run that ended without proof", () => {
  it("closes its session and says that the agent may still be running, each time it is asked", async () => {
    const closes: string[] = [];
    const options = {
      baseUrl,
      fetch: async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const { pathname } = new URL(String(url));
        if (pathname === `/v1/runs/${run.runId}`) return runAnswer(run, "unknown");
        const session = { id: run.sessionId, run_id: run.runId };
        if (init?.method !== "POST") {
          return Response.json({ ...session, status: closes.length > 0 ? "closed" : "idle" });
        }
        closes.push(pathname);
        return Response.json({ closed: true, session: { ...session, status: "closed" } });
      },
    };

    for (const _attempt of ["first", "repeated"]) {
      const failure = await closeExactCliBridgeSession(options, run).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CliBridgeSessionCloseUnprovenError);
      expect(failure).toMatchObject({
        controlRef: run,
        message: expect.stringContaining("its agent may still be running"),
      });
    }
    expect(closes).toEqual([`/v1/sessions/${run.sessionId}/close`]);
  });

  it.each([
    ["nothing was left to replay", "", "3"],
    [
      "the answer stops after its last words",
      `id: 1\ndata: ${JSON.stringify({
        choices: [{ delta: { content: "all done" }, finish_reason: "stop" }],
      })}\n\ndata: [DONE]\n\n`,
      undefined,
    ],
    ["the answer stops after the word that it was cancelled", `${cancelledFrame}data: [DONE]\n\n`, undefined],
  ])("is never read again as a turn that ended safely: %s", async (_name, frames, since) => {
    const read = async (status: string) => {
      const environment = await createCliBridgeProvider({
        baseUrl,
        capabilities: defaultCliBridgeCapabilities("opencode"),
        fetch: async (url) => new URL(String(url)).pathname.endsWith("/events")
          ? new Response(frames, { headers: runHeaders(run) })
          : runAnswer(run, status),
      }).get!(run.environmentId);
      const events: AgentEnvironmentEvent[] = [];
      let failure: unknown;
      try {
        for await (const event of environment!.session!(run.sessionId, { controlRef: run }).events(
          since === undefined ? undefined : { since },
        )) events.push(event);
      } catch (error) {
        failure = error;
      }
      return { types: events.map((event) => event.type), failure };
    };

    // The same bytes of a run that is proven done read to their end without an error.
    expect((await read("done")).failure).toBeUndefined();
    const unproven = await read("unknown");
    expect(unproven.types).not.toContain("result");
    expect(unproven.failure).toBeInstanceOf(CliBridgeRunEndUnprovenError);
    expect(unproven.failure).toMatchObject({
      controlRef: run,
      message: 'cli-bridge run "run-1" ended without proof: its agent may still be running',
    });
  });

  const completedFrame = `id: 1\ndata: ${JSON.stringify({
    choices: [{ delta: { content: "all done" }, finish_reason: "stop" }],
  })}\n\n`;

  /** One one-shot turn whose full result is "cancelled". It streams `first`, and `frames` when resumed from before it. */
  const cancelledTurn = async (frames: string, first = frames) => {
    const bridge: { status: string; control?: AgentExactRunControlRef } = { status: "cancelled" };
    let streams = 0;
    const environment = await createCliBridgeProvider({
      baseUrl,
      defaultModel: "opencode/model",
      fetch: async (url, init) => {
        const { pathname } = new URL(String(url));
        const body = init?.body === undefined
          ? undefined
          : JSON.parse(String(init.body)) as Record<string, unknown>;
        if (pathname.endsWith("/cancel")) {
          return Response.json({
            operationId: body!.operationId,
            requestDigest: body!.requestDigest,
            run: body!.run,
            status: "accepted",
            effect: "not_live",
          });
        }
        if (!pathname.endsWith("/chat/completions")) {
          return bridge.status === "running"
            ? Response.json({ ...bridge.control!, id: bridge.control!.runId, status: "running", terminal: false })
            : runAnswer(bridge.control!, bridge.status);
        }
        bridge.control ??= {
          runId: String(body!.run_id),
          provider: String(body!.provider),
          environmentId: String(body!.environment_id),
          sessionId: String(body!.session_id),
          executionId: String(body!.execution_id),
          requestDigest: run.requestDigest,
        };
        const headers = runHeaders(bridge.control);
        if (body!.stream === false) {
          return Response.json(
            { error: { type: "run_cancelled", message: "cancelled" } },
            { status: 409, headers: { ...headers, "content-type": "application/json" } },
          );
        }
        const since = new Headers(init?.headers as HeadersInit).get("last-event-id");
        const sent = streams++ === 0 ? first : frames;
        return new Response(`${since === "1" ? "" : sent}data: [DONE]\n\n`, { headers });
      },
    }).create({ idempotencyKey: "environment-1", profile: { name: "worker" } });
    const read = async (since?: string) => {
      const events: AgentEnvironmentEvent[] = [];
      let failure: unknown;
      try {
        for await (const event of environment.stream({
          prompt: "work",
          sessionId: run.sessionId,
          turnId: "turn-1",
          executionId: "run-1",
          ...(since === undefined ? {} : { lastEventId: since }),
        })) events.push(event);
      } catch (error) {
        failure = error;
      }
      return { events: events.map(({ id, type }) => ({ id, type })), failure };
    };
    return { bridge, environment, read };
  };
  const cancelledEvents = [{ id: "1:0", type: "status" }];

  it.each(["1:0", "1"])(
    "is named by the close when its stream is resumed after the word that it was cancelled, from %s",
    async (lastEventId) => {
      const proven = await cancelledTurn(cancelledFrame);
      expect(await proven.read()).toEqual({ events: cancelledEvents, failure: undefined });
      expect(await proven.read(lastEventId)).toEqual({ events: [], failure: undefined });
      expect(await proven.environment.destroy!()).toBeUndefined();

      const unproven = await cancelledTurn(cancelledFrame);
      unproven.bridge.status = "unknown";
      await unproven.read();
      const { failure } = await unproven.read(lastEventId);
      expect(failure).toBeInstanceOf(CliBridgeRunEndUnprovenError);
      expect(failure).toMatchObject({ controlRef: unproven.bridge.control });
      expect(await unproven.environment.destroy!()).toEqual({
        agentMayStillBeRunning: [unproven.bridge.control],
      });
    },
  );

  it("is not over while the Bridge still calls it active, and can be read again from the same event", async () => {
    const { bridge, environment, read } = await cancelledTurn(cancelledFrame);
    await read();
    bridge.status = "running";
    const active = await read("1:0");
    expect(active.failure).not.toBeInstanceOf(CliBridgeRunEndUnprovenError);
    expect(active.failure).toMatchObject({
      message: expect.stringContaining("remained active after its stream ended"),
    });
    bridge.status = "cancelled";
    expect(await read("1:0")).toEqual({ events: [], failure: undefined });
    expect(await environment.destroy!()).toBeUndefined();
  });

  it("is not reported as cancelled when its resumed stream had said completed", async () => {
    const proven = await cancelledTurn(completedFrame);
    expect((await proven.read("0")).events.map(({ type }) => type)).toEqual(["message.part.updated", "status"]);

    const unproven = await cancelledTurn(completedFrame);
    unproven.bridge.status = "unknown";
    const { events, failure } = await unproven.read("0");
    expect(events.map(({ type }) => type)).not.toContain("status");
    expect(failure).toBeInstanceOf(CliBridgeRunEndUnprovenError);
    expect(await unproven.environment.destroy!()).toEqual({
      agentMayStillBeRunning: [unproven.bridge.control],
    });
  });

  it("names itself to the reader of a live stream that ended without a word", async () => {
    const { bridge, read } = await cancelledTurn("");
    bridge.status = "unknown";
    const { failure } = await read();
    expect(failure).toBeInstanceOf(CliBridgeRunEndUnprovenError);
    expect(failure).toMatchObject({ controlRef: bridge.control });
  });

  /** An environment that closes its native sessions, with one completed turn in each of `sessionIds`. */
  const nativeSessions = async (sessionIds: readonly string[]) => {
    const turns = new Map<string, { digest: string; end: string; closed: boolean; control?: AgentExactRunControlRef }>();
    const down = new Set<string>();
    const closes: string[] = [];
    const view = (id: string, status: string) => ({
      id,
      object: "session",
      create_request_digest: turns.get(id)!.digest,
      backend: "pi",
      model: "pi/model",
      status,
      run_id: turns.get(id)!.control?.runId ?? null,
      internal_session_id: null,
      turns: 0,
      created_at: "2027-01-02T08:00:00.000Z",
      updated_at: "2027-01-02T08:00:00.000Z",
      capabilities: defaultCliBridgeCapabilities("pi"),
      profile_materialization_receipt: null,
      context_boundary: null,
    });
    const environment = await createCliBridgeProvider({
      baseUrl,
      defaultModel: "pi/model",
      capabilities: defaultCliBridgeCapabilities("pi"),
      closeNativeSessionsOnDestroy: true,
      fetch: async (url, init) => {
        const [, , kind, id, action] = new URL(String(url)).pathname.split("/");
        const body = init?.body === undefined
          ? undefined
          : JSON.parse(String(init.body)) as Record<string, unknown>;
        if (kind === "sessions" && id === undefined) {
          const created = String(body!.id);
          turns.set(created, { digest: canonicalCandidateDigest(body!), end: "done", closed: false });
          return Response.json(view(created, "idle"), { status: 201 });
        }
        if (kind === "runs") {
          const turn = [...turns.values()].find(({ control }) => control?.runId === id)!;
          if (action !== "events") return runAnswer(turn.control!, turn.end);
          const envelope = {
            runId: id,
            eventId: "event-1",
            sequence: 1,
            cursor: "1",
            occurredAt: "2027-01-02T08:00:00.000Z",
            receivedAt: "2027-01-02T08:00:00.010Z",
            event: { type: "status", status: "completed" },
          };
          return new Response(`id: 1\nevent: status\ndata: ${JSON.stringify(envelope)}\n\n`, {
            headers: runHeaders(turn.control!),
          });
        }
        const turn = turns.get(id!)!;
        if (action === "turns") {
          const session = view(id!, "running");
          turn.control = {
            runId: String(body!.run_id),
            provider: String(body!.provider),
            environmentId: String(body!.environment_id),
            sessionId: id!,
            executionId: String(body!.execution_id),
            requestDigest: digest(String(body!.run_id)),
          };
          return Response.json({
            session,
            run: { ...turn.control, id: turn.control.runId, status: "running", terminal: false },
            context_boundary: null,
          }, { status: 202 });
        }
        if (action === "close") {
          closes.push(id!);
          if (down.has(id!)) return new Response("down", { status: 503 });
          turn.closed = true;
          return Response.json({ closed: true, session: view(id!, "closed") });
        }
        return Response.json(view(id!, turn.closed ? "closed" : "idle"));
      },
    }).create({ idempotencyKey: "environment-1", profile: { name: "worker", harness: "pi" } });
    for (const sessionId of sessionIds) {
      for await (const _event of environment.stream({
        prompt: "work",
        sessionId,
        turnId: `turn-${sessionId}`,
        executionId: `run-${sessionId}`,
      })) {
        // The turn ends here, so the environment keeps no run to cancel.
      }
    }
    return { environment, turns, down, closes };
  };

  it("is named by the close of its environment, also when only the session's close finds out", async () => {
    const { environment, turns, closes } = await nativeSessions(["session-1"]);
    turns.get("session-1")!.end = "unknown";

    expect(await environment.destroy!()).toEqual({
      agentMayStillBeRunning: [turns.get("session-1")!.control],
    });
    expect(closes).toEqual(["session-1"]);
  });

  it("does not stay in an open session because another session could not be closed", async () => {
    const { environment, turns, down, closes } = await nativeSessions(["session-1", "session-2", "session-3"]);
    down.add("session-1").add("session-2");
    turns.get("session-3")!.end = "unknown";

    const failure = await environment.destroy!().then(() => undefined, (error: unknown) => error);
    expect(closes).toEqual(["session-1", "session-2", "session-3"]);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      "Error: cli-bridge session close returned HTTP 503",
      "Error: cli-bridge session close returned HTTP 503",
    ]);

    // Asked again, it closes what is left and still names the run.
    down.clear();
    expect(await environment.destroy!()).toEqual({
      agentMayStillBeRunning: [turns.get("session-3")!.control],
    });
    expect(closes).toEqual(["session-1", "session-2", "session-3", "session-1", "session-2"]);
  });
});
