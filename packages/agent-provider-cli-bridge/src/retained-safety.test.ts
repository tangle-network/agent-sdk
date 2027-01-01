import { createHash } from "node:crypto";
import type {
  AgentExactRunControlRef,
  AgentRunCancellationRequest,
  RuntimeEventEnvelope,
  StreamEvent,
} from "@tangle-network/agent-interface";
import { AgentRunCancellationRequestSchema } from "@tangle-network/agent-interface";
import type { AgentEnvironmentEvent } from "@tangle-network/agent-interface/environment-provider";
import { describe, expect, it } from "vitest";
import {
  closeExactCliBridgeSession,
  createCliBridgeProvider as createProvider,
  defaultCliBridgeCapabilities,
} from "./index.js";
import { cliBridgeEnvironmentId } from "./environment-identity.js";
import { visibleTextDelta } from "./retained-execution.js";

function createCliBridgeProvider(
  options: Parameters<typeof createProvider>[0],
): ReturnType<typeof createProvider> {
  return createProvider({
    capabilities: defaultCliBridgeCapabilities("opencode"),
    ...options,
  });
}

describe("retained cli-bridge safety", () => {
  it("closes only a terminal exact native session and makes repeat cleanup idempotent", async () => {
    const controlRef = exactControlRef();
    const requests: string[] = [];
    let closed = false;
    const options = {
      baseUrl: "http://bridge.local",
      fetch: async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const path = new URL(String(url)).pathname;
        requests.push(`${init?.method ?? "GET"} ${path}`);
        if (path === `/v1/runs/${controlRef.runId}`) {
          return Response.json({ ...controlRef, id: controlRef.runId, status: "done", terminal: true });
        }
        if (path === `/v1/sessions/${controlRef.sessionId}` && init?.method !== "POST") {
          return Response.json({ id: controlRef.sessionId, run_id: controlRef.runId, status: closed ? "closed" : "idle" });
        }
        if (path === `/v1/sessions/${controlRef.sessionId}/close` && init?.method === "POST") {
          closed = true;
          return Response.json({ closed: true, session: { id: controlRef.sessionId, run_id: controlRef.runId, status: "closed" } });
        }
        throw new Error(`unexpected route ${path}`);
      },
    };

    await closeExactCliBridgeSession(options, controlRef);
    await closeExactCliBridgeSession(options, controlRef);
    expect(requests.filter((request) => request.endsWith("/close"))).toEqual([
      `POST /v1/sessions/${controlRef.sessionId}/close`,
    ]);
  });

  it("refuses to close a session bound to another retained run", async () => {
    const controlRef = exactControlRef();
    const requests: string[] = [];
    await expect(closeExactCliBridgeSession({
      baseUrl: "http://bridge.local",
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        requests.push(`${init?.method ?? "GET"} ${path}`);
        if (path === `/v1/runs/${controlRef.runId}`) {
          return Response.json({ ...controlRef, id: controlRef.runId, status: "done", terminal: true });
        }
        return Response.json({ id: controlRef.sessionId, run_id: "another-run", status: "idle" });
      },
    }, controlRef)).rejects.toThrow(/another retained run/u);
    expect(requests.some((request) => request.endsWith("/close"))).toBe(false);
  });

  it("rejects unnormalized reasoning from visible result text", () => {
    expect(visibleTextDelta({
      type: "message.part.updated",
      data: {
        part: { type: "reasoning", text: "private analysis" },
        delta: "private analysis",
      },
    })).toBeUndefined();
    expect(visibleTextDelta({
      type: "message.part.updated",
      data: {
        part: { type: "text", text: "visible answer" },
        delta: "visible answer",
      },
    })).toBe("visible answer");
  });

  it("rejects a conflicting control reference before replacing the active session", async () => {
    let calls = 0;
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      defaultModel: "opencode/model",
      fetch: async (_url, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body)) as { run_id: string };
        return dispatchResponse(body);
      },
    });
    const environment = await provider.create({
      profile: { name: "worker" },
      idempotencyKey: "environment-1",
    });
    const reference = await environment.dispatch?.({
      prompt: "work",
      sessionId: "session-1",
      turnId: "turn-1",
      executionId: "run-1",
    });
    const original = reference?.controlRef as AgentExactRunControlRef;
    const conflicting: AgentExactRunControlRef = {
      ...original,
      runId: "run-2",
      executionId: "run-2",
      requestDigest: testDigest("run-2"),
    };

    expect(() => environment.session?.("session-1", { controlRef: conflicting })).toThrow(
      "control reference conflicts with the retained run",
    );
    expect(environment.session?.("session-1").controlRef).toEqual(original);
    expect(calls).toBe(1);
  });

  it("rejects a mismatched event execution before network use", async () => {
    let called = false;
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async () => {
        called = true;
        return new Response();
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(
      consumeEvents(session.events({ executionId: "another-execution" })),
    ).rejects.toThrow("event request targets another retained execution");
    expect(called).toBe(false);
  });

  it.each(["status", "result", "cancel"] as const)(
    "honors an AbortSignal while waiting for session %s",
    async (operation) => {
      let startedResolve!: () => void;
      const started = new Promise<void>((resolve) => {
        startedResolve = resolve;
      });
      const controlRef = exactControlRef();
      const provider = createCliBridgeProvider({
        baseUrl: "http://bridge.local",
        fetch: async (_url, init) => {
          init?.signal?.throwIfAborted();
          startedResolve();
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
          });
        },
      });
      const environment = (await provider.get!(controlRef.environmentId))!;
      const session = environment.session!(controlRef.sessionId, { controlRef });
      const controller = new AbortController();
      const pending = operation === "status"
        ? session.status({ signal: controller.signal })
        : operation === "result"
          ? session.result({ signal: controller.signal })
          : session.cancel({ signal: controller.signal });
      await started;

      controller.abort(new DOMException("caller stopped waiting", "AbortError"));

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    },
  );

  it("bounds status recovery and exact cancellation after an aborted stream", async () => {
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      defaultModel: "opencode/model",
      capabilities: defaultCliBridgeCapabilities("opencode"),
      cancelWaitMs: 10,
      fetch: async (url, init) => {
        if (String(url).endsWith("/v1/chat/completions")) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(new ReadableStream({
            start(controller) {
              startedResolve();
              init?.signal?.addEventListener("abort", () => {
                controller.error(init.signal?.reason);
              }, { once: true });
            },
          }), {
            status: 200,
            headers: {
              "content-type": "text/event-stream",
              ...exactHeaders({ body: JSON.stringify(body) }),
            },
          });
        }
        return new Promise<Response>(() => {});
      },
    });
    const environment = await provider.create({ profile: { name: "worker" } });
    const controller = new AbortController();
    const beganAt = performance.now();
    const pending = consumeEvents(environment.stream({
      prompt: "work",
      signal: controller.signal,
    }));
    await started;

    controller.abort(new DOMException("caller stopped work", "AbortError"));

    await expect(pending).rejects.toThrow("exact cancellation was not confirmed");
    expect(performance.now() - beganAt).toBeLessThan(500);
  });

  it("closes a pending cancellation response reader when its wait budget expires", async () => {
    let bodyClosed = false;
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      cancelWaitMs: 10,
      fetch: async () => {
        const body: AsyncIterable<Uint8Array> = {
          [Symbol.asyncIterator]() {
            return {
              next: (): Promise<IteratorResult<Uint8Array>> => new Promise(() => {}),
              return: async (): Promise<IteratorResult<Uint8Array>> => {
                bodyClosed = true;
                return { done: true, value: undefined };
              },
            };
          },
        };
        return {
          ok: true,
          status: 200,
          body,
          headers: { get: () => null },
          text: async () => "",
        } as unknown as Response;
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(session.cancel()).rejects.toMatchObject({ name: "TimeoutError" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(bodyClosed).toBe(true);
  });

  it("keeps malformed token totals unknown while retaining an exact model-call count", async () => {
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      defaultModel: "opencode/model",
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const headers = exactHeaders(init);
        if (body.stream === false) {
          return Response.json({
            choices: [{
              message: { role: "assistant", content: "done" },
              finish_reason: "stop",
            }],
            usage: {
              model_requests: 2,
              prompt_tokens: -1,
              completion_tokens: 1.5,
            },
          }, { headers });
        }
        return new Response(
          [
            'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}],"usage":{"model_requests":2,"prompt_tokens":-1,"completion_tokens":1.5}}\n\n',
            "data: [DONE]\n\n",
          ].join(""),
          {
            status: 200,
            headers: { ...headers, "content-type": "text/event-stream" },
          },
        );
      },
    });
    const environment = await provider.create({ profile: { name: "worker" } });
    const events: AgentEnvironmentEvent[] = [];

    for await (const event of environment.stream({ prompt: "work" })) events.push(event);

    expect(events[0]).toMatchObject({
      type: "usage",
      data: { modelRequests: 2 },
    });
    expect(events[0]).not.toHaveProperty("usage");
    expect(events.at(-1)).toMatchObject({
      type: "result",
      data: { finalText: "done", modelRequests: 2 },
    });
  });

  it("rejects a terminal-looking stream without the protocol end marker", async () => {
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      defaultModel: "opencode/model",
      fetch: async (_url, init) => new Response(
        'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n',
        {
          status: 200,
          headers: { ...exactHeaders(init), "content-type": "text/event-stream" },
        },
      ),
    });
    const environment = await provider.create({ profile: { name: "worker" } });

    await expect(
      consumeEvents(environment.stream({ prompt: "work" })),
    ).rejects.toThrow("without the [DONE] protocol marker");
  });

  it("reads retained canonical events without an OpenAI protocol marker", async () => {
    const controlRef = exactControlRef();
    let replayCursor: string | null = null;
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url, init) => {
        if (!String(url).endsWith("/events")) {
          return retainedRunResponse(controlRef.runId, "done", true);
        }
        replayCursor = new Headers(init?.headers).get("last-event-id");
        return canonicalEventsResponse(controlRef, canonicalEvents());
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });
    const events: AgentEnvironmentEvent[] = [];

    for await (const event of session.events({
      since: "0",
      executionId: controlRef.executionId,
    })) {
      events.push(event);
    }

    expect(replayCursor).toBe("0");
    expect(events.map((event) => event.type)).toEqual([
      "message.part.updated",
      "raw",
      "status",
    ]);
    expect(events[0]).toMatchObject({
      id: "1",
      data: {
        cursor: "1",
        sequence: 1,
        runId: "run-1",
        sessionId: "session-1",
        executionId: "run-1",
        delta: "done",
      },
      normalized: { type: "message.part.updated", delta: "done" },
    });
    expect(events[1]).toMatchObject({
      id: "2",
      usage: {
        inputTokens: 11,
        outputTokens: 4,
        reasoningTokens: 2,
        cost: 0.005,
      },
    });
    expect(events[2]).toMatchObject({
      id: "3",
      normalized: { type: "status", status: "completed" },
    });
  });

  it("replays usage, todo, compaction and background events as the Bridge recorded them", async () => {
    const controlRef = exactControlRef();
    const recorded: StreamEvent[] = [
      { type: "usage", inputTokens: 12, outputTokens: 3, scope: "turn", estimated: false },
      { type: "todo", items: [{ id: "todo-1", text: "Run the tests", status: "in_progress" }] },
      { type: "compaction", phase: "completed", summary: "The tests pass." },
      {
        type: "background",
        id: "job-1",
        kind: "shell",
        status: "running",
        toolCallId: "call-1",
        child: { kind: "shell", parent: { kind: "session", id: "session-1" }, time: { started: 100 } },
      },
      { type: "status", status: "completed" },
    ];
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url) => String(url).endsWith("/events")
        ? canonicalEventsResponse(controlRef, recorded)
        : retainedRunResponse(controlRef.runId, "done", true),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });
    const replayed: AgentEnvironmentEvent[] = [];
    for await (const event of session.events({ since: "0" })) replayed.push(event);
    expect(replayed.map((event) => event.normalized)).toEqual(recorded);
  });

  it("does not expose a canonical terminal event before matching retained status", async () => {
    const controlRef = exactControlRef();
    const observed: AgentEnvironmentEvent[] = [];
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url) => String(url).endsWith("/events")
        ? canonicalEventsResponse(controlRef, canonicalEvents())
        : retainedRunResponse(controlRef.runId, "error", true),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect((async () => {
      for await (const event of session.events({ since: "0" })) observed.push(event);
    })()).rejects.toThrow("contradicts retained run status");
    expect(observed.map((event) => event.type)).toEqual([
      "message.part.updated",
      "raw",
    ]);
  });

  it.each([
    {
      name: "missing request digest",
      mutate: (run: Record<string, unknown>) => {
        const { requestDigest: _requestDigest, ...withoutDigest } = run;
        return withoutDigest;
      },
      error: "invalid exact cancellation acknowledgement",
    },
    {
      name: "mismatched request digest",
      mutate: (run: Record<string, unknown>) => ({
        ...run,
        requestDigest: testDigest("another-run"),
      }),
      error: "cancellation acknowledgement for another request",
    },
  ])("rejects a cancellation acknowledgement with $name", async ({ mutate, error }) => {
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url, init) => {
        expect(String(url)).toBe("http://bridge.local/v1/runs/run-1/cancel");
        const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({
          operationId: request.operationId,
          requestDigest: request.requestDigest,
          run: mutate(request.run as Record<string, unknown>),
          status: "accepted",
          effect: "cancelled",
        });
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(session.cancel()).rejects.toThrow(error);
  });

  it.each([
    ["runId", "other-run"],
    ["provider", "other-provider"],
    ["environmentId", "other-environment"],
    ["sessionId", "other-session"],
    ["executionId", "other-execution"],
  ] as const)("rejects a cancellation acknowledgement with another %s", async (field, value) => {
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({
          operationId: request.operationId,
          requestDigest: request.requestDigest,
          run: {
            ...(request.run as Record<string, unknown>),
            [field]: value,
          },
          status: "accepted",
          effect: "cancelled",
        });
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(session.cancel()).rejects.toThrow(
      "cancellation acknowledgement for another request",
    );
  });

  it("sends the complete exact identity for automatic cancellation", async () => {
    const controlRef = exactControlRef();
    let cancellationRequest: unknown;
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (_url, init) => {
        cancellationRequest = JSON.parse(String(init?.body));
        const request = AgentRunCancellationRequestSchema.parse(cancellationRequest);
        return Response.json({
          operationId: request.operationId,
          requestDigest: request.requestDigest,
          run: request.run,
          status: "accepted",
          effect: "cancelled",
        });
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await session.cancel();

    expect(AgentRunCancellationRequestSchema.parse(cancellationRequest).run).toEqual(controlRef);
  });

  describe("when the Bridge cannot prove that an agent stopped", () => {
    const withoutProof = ({ operationId, requestDigest, run }: AgentRunCancellationRequest) => Response.json({
      operationId,
      requestDigest,
      run,
      status: "unknown",
      effect: "unknown",
      message: "the run ended without proof of its outcome; its runner may still be alive",
      retryable: false,
    });

    /** An environment with one dispatched run, on a stand-in Bridge that answers each cancel with `answer`. */
    async function runningEnvironment(answer: () => Response | "unknown") {
      const cancels: string[] = [];
      const provider = createCliBridgeProvider({
        baseUrl: "http://bridge.local",
        defaultModel: "opencode/model",
        fetch: async (url, init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          if (!new URL(String(url)).pathname.endsWith("/cancel")) return dispatchResponse(body);
          const request = AgentRunCancellationRequestSchema.parse(body);
          cancels.push(request.run.runId);
          const answered = answer();
          return answered !== "unknown" ? answered : withoutProof(request);
        },
      });
      const environment = await provider.create({ profile: { name: "worker" }, idempotencyKey: "environment-1" });
      const dispatched = await environment.dispatch!({
        prompt: "work",
        sessionId: "session-1",
        turnId: "turn-1",
        executionId: "run-1",
      });
      return { environment, run: dispatched.controlRef as AgentExactRunControlRef, cancels };
    }

    it("closes the environment and names the run that may still be running", async () => {
      const { environment, run, cancels } = await runningEnvironment(() => "unknown");

      expect(await environment.destroy!()).toEqual({ agentMayStillBeRunning: [run] });
      // The environment is closed: a second close repeats the answer without asking the Bridge.
      expect(await environment.destroy!()).toEqual({ agentMayStillBeRunning: [run] });
      expect(cancels).toEqual([run.runId]);
    });

    /** A stand-in Bridge that answers a cancel with `effect` and then says how the run ended. */
    function bridgeWithRun(
      effect: "cancel_requested" | "not_live" | "unknown",
      end: "cancelled" | "done" | "unknown" | "no record",
      frames?: string,
    ) {
      let sent: Record<string, unknown> = {};
      return createCliBridgeProvider({
        baseUrl: "http://bridge.local",
        defaultModel: "opencode/model",
        fetch: async (url, init) => {
          const { pathname } = new URL(String(url));
          if (pathname.endsWith("/chat/completions")) {
            sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return frames === undefined ? dispatchResponse(sent) : new Response(frames, {
              headers: { "content-type": "text/event-stream", ...exactHeaders(init) },
            });
          }
          if (pathname.endsWith("/cancel")) {
            const request = AgentRunCancellationRequestSchema.parse(JSON.parse(String(init?.body)));
            if (effect === "unknown") return withoutProof(request);
            const { operationId, requestDigest, run } = request;
            return Response.json({ operationId, requestDigest, run, status: "accepted", effect });
          }
          if (end === "no record") return new Response("run not found", { status: 404 });
          return Response.json({
            id: sent.run_id,
            provider: sent.provider,
            environmentId: sent.environment_id,
            sessionId: sent.session_id,
            executionId: sent.execution_id,
            requestDigest: testDigest(String(sent.run_id)),
            status: end,
            terminal: true,
          });
        },
      }).create({ profile: { name: "worker" }, idempotencyKey: "environment-1" });
    }
    const turn = { prompt: "work", sessionId: "session-1", turnId: "turn-1", executionId: "run-1" };
    const unproven = { agentMayStillBeRunning: [expect.objectContaining({ runId: "run-1" })] };

    it.each([
      ["cancel_requested", "cancelled", undefined],
      ["cancel_requested", "unknown", unproven],
      ["cancel_requested", "no record", unproven],
      ["not_live", "done", undefined],
      ["not_live", "unknown", unproven],
      ["not_live", "no record", unproven],
    ] as const)("reads how the run ended after the answer %s: %s", async (effect, end, answer) => {
      const environment = await bridgeWithRun(effect, end);
      await environment.dispatch!(turn);
      expect(await environment.destroy!()).toEqual(answer);
    });

    it.each([
      ["failed", '{"error":{"type":"run_lifetime_exceeded","message":"the run took too long"}}', "cli-bridge: the run took too long"],
      ["was cancelled", '{"error":{"type":"run_cancelled","message":"cancelled"}}', undefined],
    ])("names a run whose stream %s and that ended without proof", async (_name, frame, failure) => {
      const environment = await bridgeWithRun("unknown", "unknown", `data: ${frame}\n\ndata: [DONE]\n\n`);
      let thrown: unknown;
      try {
        for await (const _event of environment.stream(turn)) {
          // Only the end of the stream matters here.
        }
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Error | undefined)?.message).toBe(failure);
      expect(await environment.destroy!()).toEqual(unproven);
    });

    it("still fails a cancel of that run alone", async () => {
      const { environment } = await runningEnvironment(() => "unknown");

      await expect(environment.session!("session-1").cancel()).rejects.toThrow(
        'cli-bridge did not prove cancellation for run "run-1": unknown',
      );
    });

    it("still fails the close when the Bridge gave no answer, and lets the caller try again", async () => {
      let up = false;
      const { environment, run } = await runningEnvironment(() =>
        up ? "unknown" : new Response("down", { status: 503 }));

      await expect(environment.destroy!()).rejects.toThrow("cli-bridge cancel 503");
      up = true;
      expect(await environment.destroy!()).toEqual({ agentMayStillBeRunning: [run] });
    });
  });

  it("resumes canonical events from a previously emitted event id", async () => {
    const controlRef = exactControlRef();
    const replayCursors: Array<string | null> = [];
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url, init) => {
        if (!String(url).endsWith("/events")) {
          return retainedRunResponse(controlRef.runId, "done", true);
        }
        const cursor = new Headers(init?.headers).get("last-event-id");
        replayCursors.push(cursor);
        return cursor === "1"
          ? canonicalEventsResponse(controlRef, canonicalEvents().slice(1), 1)
          : canonicalEventsResponse(controlRef, canonicalEvents());
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });
    const firstRead: AgentEnvironmentEvent[] = [];

    for await (const event of session.events({ since: "0" })) {
      firstRead.push(event);
    }
    const firstEventId = firstRead[0]?.id;
    expect(firstEventId).toBe("1");

    const resumed: AgentEnvironmentEvent[] = [];
    for await (const event of session.events({ since: firstEventId })) {
      resumed.push(event);
    }

    expect(replayCursors).toEqual(["0", "1"]);
    expect(resumed.map((event) => event.id)).toEqual(["2", "3"]);
    expect(resumed.map((event) => event.type)).toEqual(["raw", "status"]);
    expect(resumed[0]?.data.eventId).toBe("run-1:event:2");
  });

  it("accepts an empty latest-cursor replay after terminal status proof", async () => {
    const controlRef = exactControlRef();
    const requests: string[] = [];
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url, init) => {
        const target = new URL(String(url));
        requests.push(`${init?.method ?? "GET"} ${target.pathname}${target.search}`);
        if (target.pathname.endsWith("/events")) {
          return new Response("", {
            status: 200,
            headers: canonicalEventHeaders(controlRef),
          });
        }
        return retainedRunResponse(controlRef.runId, "done", true);
      },
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(consumeEvents(session.events({ since: "3" }))).resolves.toBeUndefined();
    expect(requests).toEqual([
      "GET /v1/runs/run-1/events",
      "GET /v1/runs/run-1?wait_ms=30000",
    ]);
  });

  it("rejects an empty latest-cursor replay while the retained run is active", async () => {
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url) => new URL(String(url)).pathname.endsWith("/events")
        ? new Response("", {
            status: 200,
            headers: canonicalEventHeaders(controlRef),
          })
        : retainedRunResponse(controlRef.runId, "running", false),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(consumeEvents(session.events({ since: "3" }))).rejects.toThrow(
      "remained active after its stream ended",
    );
  });

  it("collects canonical text and usage from a retained result", async () => {
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url) => String(url).endsWith("/events")
        ? canonicalEventsResponse(controlRef, canonicalEvents())
        : retainedRunResponse(controlRef.runId, "done", true),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(session.result()).resolves.toMatchObject({
      text: "done",
      success: true,
      usage: {
        inputTokens: 11,
        outputTokens: 4,
        reasoningTokens: 2,
        cost: 0.005,
      },
      metadata: { runId: "run-1", executionId: "run-1", status: "done" },
    });
  });

  it("keeps canonical reasoning out of retained result text", async () => {
    const controlRef = exactControlRef();
    const events: StreamEvent[] = [
      {
        type: "message.part.updated",
        part: {
          id: "run-1:part:reasoning",
          sessionID: "session-1",
          messageID: "run-1:message:1",
          type: "reasoning",
          text: "private analysis",
        },
        delta: "private analysis",
      },
      ...canonicalEvents(),
    ];
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async (url) => String(url).endsWith("/events")
        ? canonicalEventsResponse(controlRef, events)
        : retainedRunResponse(controlRef.runId, "done", true),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(session.result()).resolves.toMatchObject({
      text: "done",
      success: true,
    });
  });

  it("rejects canonical events whose wire identity does not match", async () => {
    const controlRef = exactControlRef();
    const wrongRun = { ...controlRef, runId: "another-run" };
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async () => canonicalEventsResponse(
        controlRef,
        canonicalEvents(),
        0,
        wrongRun.runId,
      ),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(consumeEvents(session.events({ since: "0" }))).rejects.toThrow(
      "belongs to another retained run",
    );
  });

  it("rejects a canonical cursor that does not match its sequence", async () => {
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async () => canonicalEventsResponse(
        controlRef,
        [{ type: "status", status: "completed" }],
        0,
        controlRef.runId,
        () => 2,
      ),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(consumeEvents(session.events({ since: "0" }))).rejects.toThrow(
      "cursor does not match its sequence",
    );
  });

  it("rejects a stream that changes format after a canonical event", async () => {
    const controlRef = exactControlRef();
    const provider = createCliBridgeProvider({
      baseUrl: "http://bridge.local",
      fetch: async () => new Response(
        canonicalEventsBody(controlRef, [canonicalEvents()[0]!]) +
          'data: {"choices":[{"delta":{"content":"wrong"},"finish_reason":"stop"}]}\n\n' +
          "data: [DONE]\n\n",
        { status: 200, headers: canonicalEventHeaders(controlRef) },
      ),
    });
    const environment = (await provider.get!(controlRef.environmentId))!;
    const session = environment.session!(controlRef.sessionId, { controlRef });

    await expect(consumeEvents(session.events({ since: "0" }))).rejects.toThrow(
      "mixed canonical and OpenAI stream formats",
    );
  });
});

async function consumeEvents(events: AsyncIterable<unknown>): Promise<void> {
  for await (const _event of events) {
    // Drain events until the operation ends.
  }
}

function dispatchResponse(body: Record<string, unknown>): Response {
  const runId = String(body.run_id);
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(": connected\n\n"));
      },
    }),
    {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        ...exactHeaders({ body: JSON.stringify(body) }),
      },
    },
  );
}

function canonicalEvents(): StreamEvent[] {
  return [
    {
      type: "message.part.updated",
      part: {
        id: "run-1:part:1",
        sessionID: "session-1",
        messageID: "run-1:message:1",
        type: "text",
        text: "done",
      },
      delta: "done",
    },
    {
      type: "raw",
      backend: "pi",
      event: {
        type: "usage",
        data: {},
        usage: {
          inputTokens: 11,
          outputTokens: 4,
          reasoningTokens: 2,
          cost: 0.005,
        },
      },
    },
    { type: "status", status: "completed" },
  ];
}

function canonicalEventsResponse(
  controlRef: AgentExactRunControlRef,
  events: StreamEvent[],
  sequenceOffset = 0,
  envelopeRunId = controlRef.runId,
  frameSequence: (sequence: number) => number = (sequence) => sequence,
): Response {
  return new Response(
    canonicalEventsBody(
      controlRef,
      events,
      sequenceOffset,
      envelopeRunId,
      frameSequence,
    ),
    { status: 200, headers: canonicalEventHeaders(controlRef) },
  );
}

function canonicalEventsBody(
  controlRef: AgentExactRunControlRef,
  events: StreamEvent[],
  sequenceOffset = 0,
  envelopeRunId = controlRef.runId,
  frameSequence: (sequence: number) => number = (sequence) => sequence,
): string {
  const receivedAt = "2026-08-18T12:00:00.000Z";
  return events.map((event, index) => {
    const sequence = sequenceOffset + index + 1;
    const envelope: RuntimeEventEnvelope = {
      runId: envelopeRunId,
      eventId: `${controlRef.runId}:event:${sequence}`,
      sequence,
      receivedAt,
      event,
    };
    return [
      `id: ${frameSequence(sequence)}`,
      `event: ${event.type}`,
      `data: ${JSON.stringify(envelope)}`,
      "",
      "",
    ].join("\n");
  }).join("");
}

function canonicalEventHeaders(controlRef: AgentExactRunControlRef): HeadersInit {
  return {
    "content-type": "text/event-stream",
    "x-run-id": controlRef.runId,
    "x-run-request-digest": controlRef.requestDigest,
    "x-run-provider": controlRef.provider,
    "x-run-environment-id": controlRef.environmentId,
    "x-run-session-id": controlRef.sessionId,
    "x-run-execution-id": controlRef.executionId,
  };
}

function retainedRunResponse(
  id: string,
  status: "running" | "done" | "error" | "cancelled",
  terminal: boolean,
): Response {
  const controlRef = exactControlRef();
  return Response.json({
    id,
    provider: controlRef.provider,
    environmentId: controlRef.environmentId,
    sessionId: controlRef.sessionId,
    executionId: controlRef.executionId,
    requestDigest: testDigest(id),
    status,
    terminal,
  });
}

function exactControlRef(): AgentExactRunControlRef {
  return {
    runId: "run-1",
    provider: "cli-bridge",
    environmentId: cliBridgeEnvironmentId(
      { model: "opencode/model" },
      testDigest("environment-create-1"),
      "environment-1",
    ),
    sessionId: "session-1",
    executionId: "run-1",
    requestDigest: testDigest("run-1"),
  };
}

function testDigest(value: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function exactHeaders(init: { readonly body?: unknown } | undefined) {
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  const runId = String(body.run_id);
  return {
    "x-run-id": runId,
    "x-run-request-digest": testDigest(runId),
    "x-run-provider": String(body.provider),
    "x-run-environment-id": String(body.environment_id),
    "x-run-session-id": String(body.session_id),
    "x-run-execution-id": String(body.execution_id),
  };
}
