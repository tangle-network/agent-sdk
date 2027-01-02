import { createHash } from "node:crypto";
import {
  canonicalCandidateDigest,
  type AgentExactRunControlRef,
} from "@tangle-network/agent-interface";
import type { AgentEnvironmentEvent } from "@tangle-network/agent-interface/environment-provider";
import { describe, expect, it } from "vitest";
import { cliBridgeEnvironmentId } from "./environment-identity.js";
import {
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
    expect(unproven.failure).toMatchObject({
      message: 'cli-bridge run "run-1" ended without proof: its agent may still be running',
    });
  });

  it.each(["1:0", "1"])(
    "is named by the close when its stream is resumed after the word that it was cancelled, from %s",
    async (lastEventId) => {
      const resume = async (status: string) => {
        let control: AgentExactRunControlRef | undefined;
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
            if (!pathname.endsWith("/chat/completions")) return runAnswer(control!, status);
            control ??= {
              runId: String(body!.run_id),
              provider: String(body!.provider),
              environmentId: String(body!.environment_id),
              sessionId: String(body!.session_id),
              executionId: String(body!.execution_id),
              requestDigest: run.requestDigest,
            };
            const headers = runHeaders(control);
            if (body!.stream === false) {
              return Response.json(
                { error: { type: "run_cancelled", message: "cancelled" } },
                { status: 409, headers: { ...headers, "content-type": "application/json" } },
              );
            }
            const since = new Headers(init?.headers as HeadersInit).get("last-event-id");
            return new Response(`${since === "1" ? "" : cancelledFrame}data: [DONE]\n\n`, { headers });
          },
        }).create({ idempotencyKey: "environment-1", profile: { name: "worker" } });
        const read = async (since?: string) => {
          const ids: (string | undefined)[] = [];
          for await (const event of environment.stream({
            prompt: "work",
            sessionId: run.sessionId,
            turnId: "turn-1",
            executionId: "run-1",
            ...(since === undefined ? {} : { lastEventId: since }),
          })) ids.push(event.id);
          return ids;
        };
        expect(await read()).toEqual(["1:0"]);
        const failure = await read(lastEventId).then(() => undefined, (error: unknown) => error);
        return { control, failure, answer: await environment.destroy!() };
      };

      expect(await resume("cancelled")).toMatchObject({ failure: undefined, answer: undefined });
      const unproven = await resume("unknown");
      expect(unproven.answer).toEqual({ agentMayStillBeRunning: [unproven.control] });
      expect(unproven.failure).toMatchObject({
        message: expect.stringContaining("ended without proof: its agent may still be running"),
      });
    },
  );

  it("is named by the close of its environment, also when only the session's close finds out", async () => {
    let control: AgentExactRunControlRef | undefined;
    let sessionDigest = "";
    let end = "done";
    const closes: string[] = [];
    const sessionView = (runId: string | null, status: string) => ({
      id: run.sessionId,
      object: "session",
      create_request_digest: sessionDigest,
      backend: "pi",
      model: "pi/model",
      status,
      run_id: runId,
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
        const { pathname } = new URL(String(url));
        const body = init?.body === undefined
          ? undefined
          : JSON.parse(String(init.body)) as Record<string, unknown>;
        if (pathname === "/v1/sessions") {
          sessionDigest = canonicalCandidateDigest(body!);
          return Response.json(sessionView(null, "idle"), { status: 201 });
        }
        if (pathname.endsWith("/turns")) {
          control = {
            runId: String(body!.run_id),
            provider: String(body!.provider),
            environmentId: String(body!.environment_id),
            sessionId: run.sessionId,
            executionId: String(body!.execution_id),
            requestDigest: run.requestDigest,
          };
          return Response.json({
            session: sessionView(null, "running"),
            run: { ...control, id: control.runId, status: "running", terminal: false },
            context_boundary: null,
          }, { status: 202 });
        }
        if (pathname.endsWith("/events")) {
          const envelope = {
            runId: control!.runId,
            eventId: "event-1",
            sequence: 1,
            cursor: "1",
            occurredAt: "2027-01-02T08:00:00.000Z",
            receivedAt: "2027-01-02T08:00:00.010Z",
            event: { type: "status", status: "completed" },
          };
          return new Response(`id: 1\nevent: status\ndata: ${JSON.stringify(envelope)}\n\n`, {
            headers: runHeaders(control!),
          });
        }
        if (pathname === `/v1/runs/${control!.runId}`) return runAnswer(control!, end);
        if (pathname.endsWith("/close")) {
          closes.push(pathname);
          return Response.json({ closed: true, session: sessionView(control!.runId, "closed") });
        }
        return Response.json(sessionView(control!.runId, closes.length > 0 ? "closed" : "idle"));
      },
    }).create({ idempotencyKey: "environment-1", profile: { name: "worker", harness: "pi" } });

    for await (const _event of environment.stream({
      prompt: "work",
      sessionId: run.sessionId,
      turnId: "turn-1",
      executionId: "run-1",
    })) {
      // The turn ends here, so the environment keeps no run to cancel.
    }
    end = "unknown";

    expect(await environment.destroy!()).toEqual({ agentMayStillBeRunning: [control] });
    expect(closes).toEqual([`/v1/sessions/${run.sessionId}/close`]);
  });
});
