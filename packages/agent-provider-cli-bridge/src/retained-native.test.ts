import {
  CanonicalStreamEventSchema,
  RuntimeEventEnvelopeSchema,
  canonicalCandidateDigest,
  interactionRequestDigest,
  permissionAnswerSpec,
  type AgentExactRunControlRef,
} from "@tangle-network/agent-interface";
import {
  agentEnvironmentCreateInputDigest,
  type AgentEnvironmentCapabilities,
  type AgentEnvironmentEvent,
  type CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import { describe, expect, it } from "vitest";
import {
  createCliBridgeProvider,
  defaultCliBridgeCapabilities,
  MAX_CLI_BRIDGE_TIMEOUT_MS,
} from "./index.js";
import { discoverCliBridgeCapabilities } from "./capability-discovery.js";
import { cliBridgeEnvironmentId } from "./environment-identity.js";

const baseUrl = "http://bridge.local";
const environmentId = "native-environment";
const sessionId = "native-session";
const model = "pi/model";
const retainedEnvironmentId = cliBridgeEnvironmentId(
  { backend: "pi", model },
  agentEnvironmentCreateInputDigest({
    idempotencyKey: environmentId,
    profile: { name: "native-pi", harness: "pi" },
  }),
  environmentId,
);
const nativeRunId = "native-execution";
const runDigest = canonicalCandidateDigest("native-turn");

function sessionView(createRequestDigest: string) {
  return {
    id: sessionId,
    object: "session",
    create_request_digest: createRequestDigest,
    backend: "pi",
    model,
    status: "running",
    run_id: null,
    internal_session_id: null,
    turns: 0,
    created_at: "2026-08-15T16:00:00.000Z",
    updated_at: "2026-08-15T16:00:00.000Z",
    capabilities: defaultCliBridgeCapabilities("pi"),
    profile_materialization_receipt: null,
    context_boundary: null,
  };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events
    .map((event) => {
      const sequence = String(event.sequence);
      const type = String((event.event as Record<string, unknown>).type);
      return `id: ${sequence}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
}

function nativeEnvelope(
  sequence: number,
  event: Record<string, unknown>,
): Record<string, unknown> {
  return {
    runId: nativeRunId,
    eventId: `native-event-${sequence}`,
    sequence,
    cursor: String(sequence),
    occurredAt: "2026-08-15T16:00:00.000Z",
    receivedAt: "2026-08-15T16:00:00.010Z",
    event,
  };
}

function interactionRequest() {
  const material = {
    id: "native-interaction",
    kind: "permission",
    title: "Allow the command?",
    answerSpec: permissionAnswerSpec({ allowFeedback: false }),
    responseScopes: ["interaction" as const],
    binding: {
      runId: nativeRunId,
      provider: "cli-bridge",
      environmentId: retainedEnvironmentId,
      sessionId,
      executionId: nativeRunId,
      interactionId: "native-interaction",
    },
  };
  return {
    ...material,
    requestDigest: interactionRequestDigest(material),
  };
}

function nativeRunResponse(status = "running", terminal = false): Response {
  return Response.json({
    id: nativeRunId,
    provider: "cli-bridge",
    environmentId: retainedEnvironmentId,
    executionId: nativeRunId,
    sessionId,
    requestDigest: runDigest,
    status,
    terminal,
  });
}

function createNativeFetch(
  requests: Array<{ url: string; method: string; body?: Record<string, unknown>; since?: string }>,
  events: readonly Record<string, unknown>[] = [],
): typeof fetch {
  let createRequestDigest: string | undefined;
  return async (url, init) => {
    const target = String(url);
    const pathname = new URL(target).pathname;
    const parsedBody = init?.body === undefined
      ? undefined
      : JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({
      url: target,
      method: init?.method ?? "GET",
      ...(parsedBody ? { body: parsedBody } : {}),
      ...(new Headers(init?.headers).get("last-event-id")
        ? { since: new Headers(init?.headers).get("last-event-id")! }
        : {}),
    });
    if (pathname === "/v1/capabilities") {
      return Response.json(defaultCliBridgeCapabilities("pi"));
    }
    if (pathname === "/v1/sessions") {
      const digest = canonicalCandidateDigest(parsedBody!);
      createRequestDigest = digest;
      return Response.json(sessionView(digest), { status: 201 });
    }
    if (pathname === `/v1/sessions/${sessionId}/turns`) {
      if (createRequestDigest === undefined) {
        throw new Error("turn arrived before native session creation");
      }
      const turnRunId = String(parsedBody?.run_id);
      const turnExecutionId = String(parsedBody?.execution_id);
      return Response.json({
        session: sessionView(createRequestDigest),
        run: {
          id: turnRunId,
          provider: String(parsedBody?.provider),
          environmentId: String(parsedBody?.environment_id),
          executionId: turnExecutionId,
          sessionId,
          requestDigest: runDigest,
          status: "running",
          terminal: false,
        },
        context_boundary: null,
      }, { status: 202 });
    }
    if (pathname === `/v1/runs/${nativeRunId}/events`) {
      const since = Number(new Headers(init?.headers).get("last-event-id") ?? "0");
      const body = sse(events.filter((event) => Number(event.sequence) > since));
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-run-id": nativeRunId,
          "x-run-request-digest": runDigest,
          "x-run-provider": "cli-bridge",
          "x-run-environment-id": retainedEnvironmentId,
          "x-run-session-id": sessionId,
          "x-run-execution-id": nativeRunId,
        },
      });
    }
    if (pathname === `/v1/runs/${nativeRunId}`) {
      return nativeRunResponse("done", true);
    }
    throw new Error(`unexpected cli-bridge route: ${target}`);
  };
}

function reportedPiCapabilities(): AgentEnvironmentCapabilities {
  const { observation: _observation, ...reported } = defaultCliBridgeCapabilities("pi");
  return {
    ...reported,
    interactions: {
      ...reported.interactions!,
      kinds: ["permission", "question"],
      answerFieldTypes: ["select", "text"],
      responseScopes: ["interaction", "session"],
    },
    profile: {
      ...reported.profile,
      resources: {
        ...reported.profile.resources,
        files: false,
        tools: false,
      },
      validation: true,
      extensions: ["pi"],
    },
    sessions: { continue: true, list: true, messages: true },
    nativeContinuation: { atomicBoundary: true, requestIdempotency: true },
    workspace: {
      read: true,
      write: true,
      exec: true,
      git: true,
      upload: false,
      download: false,
    },
  };
}

describe("cli-bridge native retained sessions", () => {
  it("recovers Pi capabilities and native replay from the configured route", async () => {
    const events = [
      nativeEnvelope(1, { type: "status", status: "completed" }),
    ].map((event) => RuntimeEventEnvelopeSchema.parse(event));
    const requests: Array<{ url: string; method: string; since?: string }> = [];
    const paths = () => requests.map((request) => new URL(request.url).pathname);
    const options = { baseUrl, defaultModel: model, fetch: createNativeFetch(requests, events) };
    const provider = createCliBridgeProvider(options);

    expect((await provider.capabilities()).interactions?.responseIdempotency).toBe(true);
    const created = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });
    // The provider that created the environment rebuilds it with the document create resolved
    // from the Bridge, so a re-dispatched turn keeps its native transport and no request is sent.
    const rebuilt = await provider.get!(created.id);
    expect(rebuilt?.capabilities).toEqual(created.capabilities);
    expect(paths()).toEqual(["/v1/capabilities", "/v1/capabilities"]);

    // A provider that holds no create record, as after a process restart, asks the route again.
    const environment = await createCliBridgeProvider(options).get!(created.id);
    expect(environment?.capabilities?.interactions?.responseIdempotency).toBe(true);
    const session = environment!.session!(sessionId, {
      controlRef: {
        runId: nativeRunId,
        provider: "cli-bridge",
        environmentId: created.id,
        sessionId,
        executionId: nativeRunId,
        requestDigest: runDigest,
      },
    });
    const replayed: AgentEnvironmentEvent[] = [];
    for await (const event of session.events({ since: "0" })) replayed.push(event);

    expect(replayed.map((event) => event.id)).toEqual(["1"]);
    expect(paths()).toEqual([
      "/v1/capabilities",
      "/v1/capabilities",
      "/v1/capabilities",
      `/v1/runs/${nativeRunId}/events`,
      `/v1/runs/${nativeRunId}`,
    ]);
  });

  it("discovers the exact model route once across provider and environment intake", async () => {
    const exactModel = "pi/tangle-router/glm-5.2@latest";
    const requests: string[] = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: exactModel,
      fetch: async (url) => {
        requests.push(String(url));
        await Promise.resolve();
        return Response.json(defaultCliBridgeCapabilities("pi"));
      },
    });

    const [capabilities, environment] = await Promise.all([
      provider.capabilities(),
      provider.create({
        idempotencyKey: "shared-discovery-environment",
        profile: { name: "native-pi", harness: "pi" },
      }),
    ]);

    expect(capabilities.interactions?.kinds).toEqual(["permission"]);
    expect(capabilities.interactions?.answerFieldTypes).toEqual(["select"]);
    expect(capabilities.interactions?.responseScopes).toEqual(["interaction"]);
    expect(environment.capabilities?.interactions?.kinds).toEqual(["permission"]);
    expect(requests).toEqual([
      `${baseUrl}/v1/capabilities?model=${encodeURIComponent(exactModel)}`,
    ]);
    expect(new URL(requests[0]!).searchParams.get("model")).toBe(exactModel);
  });

  it("rejects a native turn model outside the environment route before network use", async () => {
    let called = false;
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async () => {
        called = true;
        return new Response();
      },
    });
    const environment = await provider.create({
      idempotencyKey: "model-bound-environment",
      profile: { name: "native-pi", harness: "pi" },
    });

    await expect(environment.dispatch!({
      prompt: "do not change routes",
      model: "pi/another-model",
      sessionId,
      turnId: "model-bound-turn",
      executionId: "model-bound-run",
    })).rejects.toThrow("create another environment");
    expect(called).toBe(false);
  });

  it("rejects a native session prompt outside the environment model before network use", async () => {
    let called = false;
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async () => {
        called = true;
        return new Response();
      },
    });
    const environment = await provider.create({
      idempotencyKey: "session-model-bound-environment",
      profile: { name: "native-pi", harness: "pi" },
    });
    const session = environment.session!(sessionId);

    await expect(session.prompt({
      prompt: "keep the retained route",
      model: "pi/another-model",
      turnId: "session-model-bound-turn",
      executionId: "session-model-bound-run",
    })).rejects.toThrow("create another environment");
    expect(called).toBe(false);
  });

  it.each([
    { field: "provider", value: undefined },
    { field: "provider", value: "other-provider" },
    { field: "environmentId", value: undefined },
    { field: "environmentId", value: "other-environment" },
  ] as const)("rejects native admission with $field=$value", async ({ field, value }) => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const delegate = createNativeFetch(requests);
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async (url, init) => {
        const response = await delegate(url, init);
        if (!new URL(String(url)).pathname.endsWith("/turns")) return response;
        const body = await response.json() as {
          session: Record<string, unknown>;
          run: Record<string, unknown>;
        };
        if (value === undefined) delete body.run[field];
        else body.run[field] = value;
        return Response.json(body, { status: response.status });
      },
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    await expect(environment.dispatch!({
      prompt: "keep exact identity",
      sessionId,
      turnId: "forged-native-turn",
      executionId: nativeRunId,
    })).rejects.toThrow("mismatched run coordinates");
  });

  it("intersects Bridge truth with methods implemented by this provider", async () => {
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      fetch: async () => Response.json(reportedPiCapabilities()),
    });

    const capabilities = await provider.capabilities();
    expect(capabilities.profile.resources).toMatchObject({
      files: false,
      tools: false,
    });
    expect(capabilities.profile.validation).toBe(false);
    expect(capabilities.profile.extensions).toBeUndefined();
    expect(capabilities.sessions).toEqual({ continue: true, list: false, messages: false });
    expect(capabilities.nativeContinuation).toEqual({
      atomicBoundary: true,
      requestIdempotency: true,
    });
    expect(capabilities.workspace).toEqual({
      read: false,
      write: false,
      exec: false,
      git: false,
      upload: false,
      download: false,
      cwdBases: { repository: false, host: true },
    });
    // Interaction kinds, answer fields and scopes are published as the Bridge advertised them.
    expect(capabilities.interactions?.kinds).toEqual(["permission", "question"]);
    expect(capabilities.interactions?.answerFieldTypes).toEqual(["select", "text"]);
    expect(capabilities.observation?.modelUsage).toBe(true);

    const environment = await provider.create({
      idempotencyKey: "narrowed-capability-environment",
      profile: { name: "native-pi", harness: "pi" },
    });
    expect(environment.capabilities).toEqual(capabilities);
    expect(environment.read).toBeUndefined();
    expect(environment.write).toBeUndefined();
    expect(environment.exec).toBeUndefined();
  });

  it("fails closed when Bridge capability discovery is unavailable", async () => {
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      fetch: async () => new Response("backend unavailable", { status: 503 }),
    });

    await expect(provider.capabilities()).rejects.toThrow(
      /capability discovery returned HTTP 503: backend unavailable/,
    );
    await expect(provider.create({
      idempotencyKey: "unavailable-discovery-environment",
      profile: { name: "native-pi", harness: "pi" },
    })).rejects.toThrow(/capability discovery returned HTTP 503/);
  });

  it("rejects invalid capability documents and retries discovery", async () => {
    let requests = 0;
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      fetch: async () => {
        requests += 1;
        if (requests === 1) return Response.json({ interactions: {} });
        return Response.json(defaultCliBridgeCapabilities("pi"));
      },
    });

    await expect(provider.capabilities()).rejects.toThrow(
      /invalid capability document/,
    );
    await expect(provider.capabilities()).resolves.toMatchObject({
      interactions: { kinds: ["permission"] },
    });
    expect(requests).toBe(2);
  });

  function bridgeServing(document: unknown) {
    return { baseUrl, defaultModel: model, fetch: async () => Response.json(document) };
  }

  it("reads modelReroutes from a Bridge capability document", async () => {
    const reported = { ...defaultCliBridgeCapabilities("pi"), modelReroutes: true };

    const discovered = await discoverCliBridgeCapabilities(bridgeServing(reported), model);
    expect(discovered.modelReroutes).toBe(true);
    expect(discovered).toEqual(reported);
  });

  it("drops capability keys a newer Bridge adds and still validates known keys", async () => {
    const reported = defaultCliBridgeCapabilities("pi");
    const newer = {
      ...reported,
      futureCapability: true,
      streaming: { ...reported.streaming, futureStreamFlag: true },
    };

    const discovered = await discoverCliBridgeCapabilities(bridgeServing(newer), model);
    expect(discovered).not.toHaveProperty("futureCapability");
    expect(discovered).toEqual(reported);
    await expect(createCliBridgeProvider(bridgeServing(newer)).capabilities()).resolves
      .toMatchObject({ interactions: { kinds: ["permission"] } });

    const wrongType = discoverCliBridgeCapabilities(
      bridgeServing({ ...reported, futureCapability: true, placement: "yes" }),
      model,
    );
    await expect(wrongType).rejects.toThrow(/invalid capability document/);
    await expect(wrongType).rejects.toMatchObject({
      cause: { issues: [expect.objectContaining({ code: "invalid_type", path: ["placement"] })] },
    });
  });

  it("does not expose native interactions unless Bridge proves the complete contract", async () => {
    const requests: string[] = [];
    const { interactions: _interactions, ...incomplete } = defaultCliBridgeCapabilities("pi");
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      fetch: async (url) => {
        requests.push(String(url));
        return Response.json(incomplete);
      },
    });
    const environment = await provider.create({
      idempotencyKey: "incomplete-contract-environment",
      profile: { name: "native-pi", harness: "pi" },
    });

    expect(environment.capabilities?.interactions).toBeUndefined();
    expect(environment.respondToInteraction).toBeUndefined();
    await expect(environment.dispatch!({
      prompt: "do not route this as a native interaction",
      sessionId,
      turnId: "incomplete-contract-turn",
      executionId: "incomplete-contract-execution",
      interactions: { permission: true },
    })).rejects.toThrow(/does not advertise requested interaction kind/);
    expect(requests).toEqual([`${baseUrl}/v1/capabilities?model=${encodeURIComponent(model)}`]);
  });

  it.each([
    { ids: { executionId: nativeRunId }, missing: "turnId" },
    { ids: { turnId: "stable-turn" }, missing: "executionId" },
  ] as const)("rejects a native turn without stable $missing", async ({ ids }) => {
    let calls = 0;
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async () => {
        calls += 1;
        throw new Error("native request should not start");
      },
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    await expect(environment.dispatch!({
      prompt: "must be retry safe",
      sessionId,
      ...ids,
    })).rejects.toThrow(`stable turnId and executionId`);
    expect(calls).toBe(0);
  });

  it("retains a profile-selected Pi route and returns null for unknown caller-owned ids", async () => {
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: "codex/model",
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async (url, init) => new URL(String(url)).pathname.startsWith("/v1/context-transfer-environments/")
        ? Response.json({ error: { type: "not_found_error" } }, { status: 404 })
        : new Response("data: [DONE]\n\n", {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-run-id": "codex-run",
          "x-run-request-digest": canonicalCandidateDigest("codex-run"),
        },
      }),
    });
    // The declared document proves the native session, so it holds for every runner on it.
    expect((await provider.capabilities()).interactions?.responseIdempotency).toBe(true);
    const pi = await provider.create({
      idempotencyKey: "pi-environment",
      profile: { name: "pi", harness: "pi" },
    });
    expect(pi.capabilities?.interactions?.responseIdempotency).toBe(true);
    expect(pi.respondToInteraction).toBeTypeOf("function");
    const reconnectedPi = await provider.get!(pi.id);
    expect(reconnectedPi?.capabilities?.interactions?.responseIdempotency).toBe(true);
    expect(reconnectedPi?.respondToInteraction).toBeTypeOf("function");
    await expect(provider.get!("pi-environment")).resolves.toBeNull();
    const codex = await provider.create({
      idempotencyKey: "codex-environment",
      profile: { name: "codex", harness: "codex" },
    });
    expect(codex.capabilities?.interactions?.responseIdempotency).toBe(true);
    expect(codex.respondToInteraction).toBeTypeOf("function");
    expect(codex.session!("codex-session").steerRun).toBeTypeOf("function");
  });

  it("uses native session turns and forwards exact interaction posture, including empty maps", async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch(requests),
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    const first = await environment.dispatch!({
      prompt: "start safely",
      sessionId,
      turnId: "turn-1",
      executionId: "native-execution",
      detach: true,
      interactions: { permission: true },
    });
    await environment.dispatch!({
      prompt: "continue safely",
      sessionId,
      turnId: "turn-2",
      executionId: "native-execution-2",
      interactions: {},
    });
    await environment.dispatch!({
      prompt: "deny safely",
      sessionId,
      turnId: "turn-3",
      executionId: "native-execution-3",
      interactions: { permission: false },
    });
    await environment.dispatch!({
      prompt: "omit posture",
      sessionId,
      turnId: "turn-4",
      executionId: "native-execution-4",
    });

    expect(first.controlRef).toMatchObject({
      runId: nativeRunId,
      provider: "cli-bridge",
      environmentId: retainedEnvironmentId,
      sessionId,
      executionId: nativeRunId,
      requestDigest: runDigest,
    });
    expect(requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      "POST /v1/sessions",
      "POST /v1/sessions/native-session/turns",
      "POST /v1/sessions/native-session/turns",
      "POST /v1/sessions/native-session/turns",
      "POST /v1/sessions/native-session/turns",
    ]);
    expect(requests.some((request) => request.url.endsWith("/v1/chat/completions"))).toBe(false);
    expect(requests[1]?.body).toMatchObject({
      message: "start safely",
      turn_id: "turn-1",
      execution_id: "native-execution",
      run_id: "native-execution",
      provider: "cli-bridge",
      environment_id: environment.id,
      interactions: { permission: true },
    });
    expect(requests[2]?.body).toMatchObject({
      message: "continue safely",
      turn_id: "turn-2",
      execution_id: "native-execution-2",
      run_id: "native-execution-2",
      interactions: {},
    });
    expect(requests[3]?.body).toMatchObject({ interactions: { permission: false } });
    expect(requests[4]?.body).not.toHaveProperty("interactions");
    expect(requests[1]?.body).not.toHaveProperty("metadata.interactions");
    expect(requests[1]?.body).not.toHaveProperty("detach");

    const detachedStream = async () => {
      for await (const _event of environment.stream({
        prompt: "do not open a detached stream",
        sessionId,
        turnId: "turn-stream-detach",
        executionId: "native-stream-detach",
        detach: true,
      })) {
        // A detached stream must fail before it emits an event.
      }
    };
    await expect(detachedStream()).rejects.toThrow(
      "cli-bridge provider does not support detached turns",
    );
  });

  it("cancels a native turn after a 2xx admission response loses its coordinates", async () => {
    const requests: string[] = [];
    let createRequestDigest: string | undefined;
    let statusReads = 0;
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async (url, init) => {
        const target = new URL(String(url));
        const method = init?.method ?? "GET";
        requests.push(`${method} ${target.pathname}${target.search}`);
        const body = init?.body === undefined
          ? undefined
          : JSON.parse(String(init.body)) as Record<string, unknown>;
        if (target.pathname === "/v1/sessions") {
          createRequestDigest = canonicalCandidateDigest(body);
          return Response.json(sessionView(createRequestDigest), { status: 201 });
        }
        if (target.pathname === `/v1/sessions/${sessionId}/turns`) {
          return Response.json({
            session: sessionView(createRequestDigest!),
            run: {
              id: "wrong-run-after-admission",
              provider: String(body?.provider),
              environmentId: String(body?.environment_id),
              executionId: "wrong-execution",
              sessionId,
              requestDigest: runDigest,
              status: "running",
              terminal: false,
            },
          }, { status: 202 });
        }
        if (target.pathname === `/v1/runs/${nativeRunId}/cancel`) {
          const request = body as {
            operationId: string;
            requestDigest: string;
            run: AgentExactRunControlRef;
          };
          return Response.json({
            operationId: request.operationId,
            requestDigest: request.requestDigest,
            run: request.run,
            status: "accepted",
            effect: "cancel_requested",
          });
        }
        if (target.pathname === `/v1/runs/${nativeRunId}`) {
          statusReads += 1;
          return nativeRunResponse(statusReads === 1 ? "running" : "cancelled", statusReads > 1);
        }
        throw new Error(`unexpected cli-bridge route: ${target}`);
      },
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    await expect(environment.dispatch!({
      prompt: "continue even if the response is dropped",
      sessionId,
      turnId: "dropped-response-turn",
      executionId: nativeRunId,
    })).rejects.toThrow("mismatched run coordinates");

    expect(requests).toEqual([
      "POST /v1/sessions",
      "POST /v1/sessions/native-session/turns",
      "GET /v1/runs/native-execution",
      "POST /v1/runs/native-execution/cancel",
      expect.stringMatching(/^GET \/v1\/runs\/native-execution\?wait_ms=\d+$/),
    ]);
    for (const request of requests.slice(4)) {
      const waitMs = Number(
        new URL(request.slice(4), baseUrl).searchParams.get("wait_ms"),
      );
      expect(waitMs).toBeGreaterThan(0);
      expect(waitMs).toBeLessThanOrEqual(30_000);
    }
    expect(statusReads).toBe(2);
  });

  it("forwards every retained Bridge control without collapsing it into metadata", async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      defaultExecution: { kind: "host", jail: { mode: "fs-jail" }, acquireTimeoutMs: MAX_CLI_BRIDGE_TIMEOUT_MS },
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch(requests),
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
      workspace: { cwd: { base: "host", path: "" } },
      env: { BRIDGE_TEST_MODE: "retained" },
      metadata: { source: "focused-test" },
      providerOptions: { route: "native" },
    });

    await environment.dispatch!({
      prompt: "inspect the attachment",
      parts: [{ type: "file", filename: "README.md", path: "README.md" }],
      sessionId,
      turnId: "wire-turn",
      executionId: "wire-execution",
      interactions: { permission: true },
      context: {},
      providerOptions: {},
    });

    expect(requests[0]?.body).toMatchObject({
      id: sessionId,
      model,
      interaction_policy: "interactive",
      cwd: "",
      execution: { kind: "host", jail: { mode: "fs-jail" }, acquireTimeoutMs: MAX_CLI_BRIDGE_TIMEOUT_MS },
      env: { BRIDGE_TEST_MODE: "retained" },
      provider_options: { route: "native" },
    });
    // Metadata labels the environment, and the session outlives it.
    expect(requests[0]?.body).not.toHaveProperty("metadata");
    expect(requests[1]?.body).toEqual({
      message: "inspect the attachment",
      parts: [{ type: "file", filename: "README.md", path: "README.md" }],
      turn_id: "wire-turn",
      execution_id: "wire-execution",
      run_id: "wire-execution",
      provider: "cli-bridge",
      environment_id: environment.id,
      interactions: { permission: true },
      context: {},
      provider_options: {},
    });
    expect(requests[1]?.body).not.toHaveProperty("metadata");
  });

  describe("a session resumed from a new environment", () => {
    /** A stand-in Bridge that keeps its sessions as the real one does: a create for a known id is a conflict. */
    function bridgeWithSessions() {
      const digests = new Map<string, string>();
      const turns: Array<{ session: string; environment: unknown }> = [];
      const answer = createNativeFetch([]);
      const fetch: typeof globalThis.fetch = async (url, init) => {
        const { pathname } = new URL(String(url));
        const [, , collection, id, action] = pathname.split("/");
        if (collection !== "sessions") return answer(url, init);
        const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>;
        if (id === undefined) {
          if (digests.has(String(body!.id))) {
            return Response.json({
              error: { type: "session_identity_conflict", message: `retained session ${JSON.stringify(body!.id)} already exists` },
            }, { status: 409 });
          }
          digests.set(String(body!.id), canonicalCandidateDigest(body!));
          return Response.json(sessionView(digests.get(String(body!.id))!), { status: 201 });
        }
        if (action === undefined) return Response.json(sessionView(digests.get(id)!));
        turns.push({ session: id, environment: body!.environment_id });
        return Response.json({
          session: sessionView(digests.get(id)!),
          run: {
            id: body!.run_id,
            provider: body!.provider,
            environmentId: body!.environment_id,
            executionId: body!.execution_id,
            sessionId: id,
            requestDigest: runDigest,
            status: "running",
            terminal: false,
          },
          context_boundary: null,
        }, { status: 202 });
      };
      return { digests, turns, fetch };
    }

    const visit = async (
      provider: ReturnType<typeof createCliBridgeProvider>,
      name: string,
      input: Partial<CreateAgentEnvironmentInput> = {},
    ) => {
      const environment = await provider.create({
        profile: { name: "native-pi", harness: "pi" },
        workspace: { cwd: { base: "host", path: "/work" } },
        // Agent Runtime labels every environment with the key of the worker it was made for.
        metadata: { retainedIdempotencyKey: `runtime:${name}` },
        idempotencyKey: `runtime:${name}`,
        ...input,
      });
      await environment.dispatch!({ prompt: name, sessionId, turnId: `${name}-turn`, executionId: `${name}-run` });
      return environment;
    };
    const connect = (bridge: ReturnType<typeof bridgeWithSessions>) => createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: bridge.fetch,
    });

    it("continues the conversation, also after the provider restarted", async () => {
      const bridge = bridgeWithSessions();
      const provider = connect(bridge);
      const draft = await visit(provider, "draft");
      const revise = await visit(provider, "revise");
      const restarted = await visit(connect(bridge), "after-restart");

      expect(new Set([draft.id, revise.id, restarted.id]).size).toBe(3);
      expect(bridge.turns).toEqual([draft, revise, restarted].map(({ id }) => ({ session: sessionId, environment: id })));
    });

    it("finds a session that an earlier release created with the environment's metadata", async () => {
      const bridge = bridgeWithSessions();
      bridge.digests.set(sessionId, canonicalCandidateDigest({
        id: sessionId,
        model,
        interaction_policy: "interactive",
        cwd: "/work",
        agent_profile: { name: "native-pi", harness: "pi" },
        metadata: { retainedIdempotencyKey: "runtime:draft" },
      }));

      await visit(connect(bridge), "draft");
      expect(bridge.turns).toHaveLength(1);
    });

    it("refuses a changed session and names what changed", async () => {
      const bridge = bridgeWithSessions();
      const provider = connect(bridge);
      await visit(provider, "draft");

      const changed = { workspace: { cwd: { base: "host" as const, path: "/elsewhere" } }, env: { MODE: "revise" } };
      await expect(visit(provider, "revise", changed)).rejects.toThrow(
        `cli-bridge retained session ${JSON.stringify(sessionId)} was created with another request: cwd, env changed.`,
      );
      // Another process knows only what is compared, until the session has matched one of its requests.
      const restarted = connect(bridge);
      await expect(visit(restarted, "revise", changed)).rejects.toThrow(/another request: cwd, execution, .* differs/u);
      await visit(restarted, "continue");
      await expect(visit(restarted, "revise", changed)).rejects.toThrow("another request: cwd, env changed.");
      expect(bridge.turns).toHaveLength(2);
    });
  });

  it("rejects retained inputs that Bridge cannot represent before network use", async () => {
    const unsupported: Array<{
      label: string;
      input: Partial<CreateAgentEnvironmentInput>;
    }> = [
      { label: "workspace.repoUrl", input: { workspace: { repoUrl: "https://example.com/repo.git" } } },
      {
        label: "workspace.gitRef",
        input: {
          workspace: {
            repoUrl: "https://example.com/repo.git",
            gitRef: "main",
          },
        },
      },
      { label: "workspace.image", input: { workspace: { image: "node:22" } } },
      { label: "workspace.providerOptions", input: { workspace: { providerOptions: { size: "large" } } } },
      { label: "resources", input: { resources: { cpu: 2 } } },
      { label: "secrets", input: { secrets: ["router-key"] } },
    ];

    for (const [index, testCase] of unsupported.entries()) {
      const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
      const provider = createCliBridgeProvider({
        baseUrl,
        defaultModel: model,
        capabilities: defaultCliBridgeCapabilities("pi"),
        fetch: createNativeFetch(requests),
      });
      const environment = await provider.create({
        profile: { name: "native-pi", harness: "pi" },
        idempotencyKey: `${environmentId}-${index}`,
        ...testCase.input,
      });

      await expect(environment.dispatch!({
        prompt: "must fail before Bridge",
        sessionId,
        turnId: `unsupported-turn-${index}`,
        executionId: `unsupported-execution-${index}`,
      })).rejects.toThrow(new RegExp(testCase.label.replace(".", "\\."), "u"));
      expect(requests, testCase.label).toEqual([]);
    }
  });

  it("rejects a retained turn timeout before creating the retained session", async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch(requests),
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    await expect(environment.dispatch!({
      prompt: "must fail before Bridge",
      sessionId,
      turnId: "unsupported-turn",
      executionId: "unsupported-execution",
      timeoutMs: 1_000,
    })).rejects.toThrow(/timeoutMs/);
    expect(requests).toEqual([]);
  });

  it("rejects sandbox execution before creating a retained session", async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      defaultExecution: {
        kind: "sandbox",
        repoUrl: "https://example.com/repo.git",
      },
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch(requests),
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    await expect(environment.dispatch!({
      prompt: "must fail before Bridge",
      sessionId,
      turnId: "sandbox-turn",
      executionId: "sandbox-execution",
    })).rejects.toThrow(/cannot execute in a sandbox/);
    expect(requests).toEqual([]);
  });

  it("defines the companion cli-bridge request shape for retained interaction turns", async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch(requests),
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });

    await environment.dispatch!({
      prompt: "contract test",
      sessionId,
      turnId: "contract-turn",
      executionId: "contract-execution",
      interactions: { permission: true },
    });

    const turnBody = requests[1]?.body;
    expect(turnBody).toEqual({
      message: "contract test",
      turn_id: "contract-turn",
      execution_id: "contract-execution",
      run_id: "contract-execution",
      provider: "cli-bridge",
      environment_id: environment.id,
      interactions: { permission: true },
    });
    expect(turnBody).not.toHaveProperty("metadata");
  });

  it("replays canonical events, served model, usage, plans, cancellations, and unknown provider events", async () => {
    const request = interactionRequest();
    const part = {
      id: "native-part",
      sessionID: sessionId,
      messageID: "native-message",
      type: "text" as const,
      text: "finished",
    };
    const events = [
      nativeEnvelope(1, { type: "status", status: "started" }),
      nativeEnvelope(2, { type: "interaction", request }),
      nativeEnvelope(3, {
        type: "raw",
        backend: "pi",
        event: {
          type: "usage",
          data: {},
          usageMode: "delta",
          usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5, cost: 0.01 },
        },
      }),
      nativeEnvelope(4, { type: "message.part.updated", part, delta: "finished" }),
      nativeEnvelope(5, {
        type: "plan.submitted",
        plan: {
          id: "plan-1",
          revision: 1,
          body: "inspect the result",
          submittedAt: "2026-08-15T16:00:00.000Z",
        },
      }),
      nativeEnvelope(6, {
        type: "interaction.cancel",
        id: request.id,
        reason: "turn completed",
      }),
      nativeEnvelope(7, {
        type: "raw",
        backend: "pi",
        event: {
          type: "future-provider-event",
          payload: { retained: true },
          usageMode: "delta",
          data: { provider_models: ["unrecognized-model"] },
        },
      }),
      nativeEnvelope(8, {
        type: "raw",
        backend: "pi",
        event: {
          type: "raw",
          data: { model: "served-20261130", provider_models: ["served-20261130"] },
        },
      }),
      nativeEnvelope(9, { type: "status", status: "completed" }),
    ].map((event) => RuntimeEventEnvelopeSchema.parse(event));
    const requests: Array<{ url: string; method: string; since?: string }> = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch(requests, events),
    });
    const environment = await provider.create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });
    const reference = await environment.dispatch!({
      prompt: "run the native turn",
      sessionId,
      turnId: "native-turn",
      executionId: "native-execution",
    });
    const session = environment.session!(reference.id);
    const replayed: AgentEnvironmentEvent[] = [];
    for await (const event of session.events({ since: "0" })) replayed.push(event);

    expect(replayed.map((event) => event.id)).toEqual([
      "1", "2", "3", "4", "5", "6", "7", "8", "9",
    ]);
    for (const event of replayed) {
      expect(() => CanonicalStreamEventSchema.parse(event.normalized)).not.toThrow();
      expect(() => RuntimeEventEnvelopeSchema.parse(event.providerEvent)).not.toThrow();
    }
    expect(replayed[1]).toMatchObject({
      type: "interaction",
      normalized: {
        type: "interaction",
        request: {
          binding: {
            provider: "cli-bridge",
            environmentId: retainedEnvironmentId,
            sessionId,
            executionId: nativeRunId,
            interactionId: "native-interaction",
          },
          requestDigest: request.requestDigest,
        },
      },
    });
    expect(replayed[2]?.usage).toEqual({
      inputTokens: 3,
      outputTokens: 2,
      totalTokens: 5,
      cost: 0.01,
    });
    expect(replayed[2]?.usageMode).toBe("delta");
    expect(replayed[4]?.normalized).toMatchObject({ type: "plan.submitted" });
    expect(replayed[5]?.normalized).toMatchObject({
      type: "interaction.cancel",
      id: "native-interaction",
    });
    expect(replayed[6]?.data).toMatchObject({
      backend: "pi",
      event: { type: "future-provider-event", payload: { retained: true } },
    });
    expect(replayed[6]?.data).not.toHaveProperty("provider_models");
    expect(replayed[6]).not.toHaveProperty("usageMode");
    expect(replayed[7]?.data).toMatchObject({
      model: "served-20261130",
      provider_model: "served-20261130",
      provider_models: ["served-20261130"],
    });
    expect(requests.find((request) => request.url.endsWith("/events"))?.since).toBe("0");

    const afterThree: AgentEnvironmentEvent[] = [];
    for await (const event of session.events({ since: "3" })) afterThree.push(event);
    expect(afterThree.map((event) => event.id)).toEqual(["4", "5", "6", "7", "8", "9"]);
    expect(requests.filter((request) => request.url.endsWith("/events")).at(-1)?.since).toBe("3");
  });

  // The Bridge reports one receipt for each model call, with its own counters beside the portable
  // ones. A call that reported only part of its tokens carries no portable usage at all.
  it.each([
    { scenario: "complete", measured: true },
    { scenario: "one call without an input count", measured: false },
    { scenario: "one call that measured zero", measured: true },
  ])("reports the same usage live, in the result and after a restart: $scenario", async ({ scenario, measured }) => {
    const receipt = (usage: Record<string, unknown>, portable?: Record<string, unknown>) => ({
      type: "raw",
      backend: "pi",
      event: {
        type: "usage",
        data: { modelRequests: 1, usage, estimatedCostUsd: 0.25 },
        ...(portable === undefined ? {} : { usage: portable }),
        usageMode: "delta",
        providerEvent: { usage },
      },
    });
    const base = { model_requests: 1, estimated: false, cost_known: false };
    const whole = receipt(
      { ...base, prompt_tokens: 3, completion_tokens: 2 }, { inputTokens: 3, outputTokens: 2 });
    const middle = scenario === "one call without an input count"
      ? receipt({ ...base, completion_tokens: 40 })
      : scenario === "one call that measured zero"
        ? receipt({ ...base, prompt_tokens: 0, completion_tokens: 0 }, { inputTokens: 0, outputTokens: 0 })
        : whole;
    const options = {
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch([], [
        ...[whole, middle, whole].map((event, index) => nativeEnvelope(index + 1, event)),
        nativeEnvelope(4, { type: "status", status: "completed" }),
      ]),
    };
    const environment = await createCliBridgeProvider(options).create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });
    const live: string[] = [];
    const marks: unknown[] = [];
    for await (const event of environment.stream({
      prompt: "run three model calls",
      sessionId,
      turnId: "native-turn",
      executionId: nativeRunId,
    })) {
      if (event.usageMode === undefined) continue;
      live.push((await environment.observe!()).modelUsage!.state);
      marks.push(event.data.tokensKnown);
    }
    const session = environment.session!(sessionId);
    const controlRef = session.controlRef;
    if (!controlRef) throw new Error("the native stream left no exact run reference");
    const result = await session.result();
    const rebuilt = (await createCliBridgeProvider(options).get!(environment.id))!;
    const replay = await rebuilt.session!(sessionId, { controlRef }).result();

    const tokens = scenario === "complete"
      ? { inputTokens: 9, outputTokens: 6 } : { inputTokens: 6, outputTokens: 4 };
    const total = { ...tokens, estimatedCost: 0.75, costStatus: "estimated" };
    expect(live).toEqual(measured
      ? ["known", "known", "known"] : ["known", "unavailable", "unavailable"]);
    expect(marks).toEqual(measured ? [undefined, undefined, undefined] : [undefined, false, undefined]);
    expect(result.usage).toEqual(measured ? total : undefined);
    expect(result.metadata).toMatchObject({
      modelRequests: 3,
      provider_usage: { model_requests: 3, completion_tokens: measured ? tokens.outputTokens : 44, estimated: false },
    });
    expect(result.metadata?.provider_usage).toHaveProperty("estimated_cost", 0.75);
    expect(replay.usage).toEqual(result.usage);
    expect(replay.metadata).toEqual(result.metadata);
    for (const handle of [environment, rebuilt]) {
      expect((await handle.observe!()).modelUsage).toMatchObject(measured
        ? { state: "known", value: total, provenance: { source: controlRef.executionId } }
        : { state: "unavailable" });
    }
  });

  // Cursor "1" resumes after the first receipt; cursor "0" reads the run again from its start.
  it.each([
    { scenario: "resumes with a whole receipt", lastEventId: "1", partial: false, resumed: ["unavailable"] },
    { scenario: "resumes with a partial receipt", lastEventId: "1", partial: true, resumed: ["unavailable"] },
    { scenario: "starts over", lastEventId: "0", partial: false, resumed: ["known", "known"] },
  ])("does not keep a stale total when a cut stream $scenario", async ({ lastEventId, partial, resumed }) => {
    const first = { inputTokens: 10, outputTokens: 4 };
    const second = { inputTokens: 5, outputTokens: 40 };
    const receipt = (wire: Record<string, unknown>, usage?: Record<string, unknown>) => ({
      type: "raw",
      backend: "pi",
      event: {
        type: "usage",
        data: { modelRequests: 1 },
        ...(usage === undefined ? {} : { usage }),
        usageMode: "delta",
        providerEvent: { usage: { ...wire, model_requests: 1, estimated: false } },
      },
    });
    const events = [nativeEnvelope(1, receipt({ prompt_tokens: 10, completion_tokens: 4 }, first))];
    const environment = await createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: createNativeFetch([], events),
    }).create({
      idempotencyKey: environmentId,
      profile: { name: "native-pi", harness: "pi" },
    });
    const turn = {
      prompt: "run two model calls", sessionId, turnId: "native-turn", executionId: nativeRunId,
    };
    const modelUsage = async () => (await environment.observe!()).modelUsage!;
    await expect((async () => {
      for await (const _event of environment.stream(turn)) { /* read until the connection drops */ }
    })()).rejects.toThrow("ended without terminal status");
    expect(await modelUsage()).toMatchObject({ state: "known", value: first });
    events.push(
      nativeEnvelope(2, partial
        ? receipt({ completion_tokens: 40 })
        : receipt({ prompt_tokens: 5, completion_tokens: 40 }, second)),
      nativeEnvelope(3, { type: "status", status: "completed" }),
    );

    const states: string[] = [];
    for await (const event of environment.stream({ ...turn, lastEventId })) {
      if (event.usageMode !== undefined) states.push((await modelUsage()).state);
    }
    expect(states).toEqual(resumed);

    const result = await environment.session!(sessionId).result();
    const whole = { inputTokens: 15, outputTokens: 44 };
    expect(result.usage).toEqual(partial ? undefined : whole);
    expect(await modelUsage()).toMatchObject(partial
      ? { state: "unavailable" } : { state: "known", value: whole });
  });

  it("rejects a native replay response without the accepted run identity", async () => {
    const requests: Array<{
      url: string;
      method: string;
      body?: Record<string, unknown>;
      since?: string;
    }> = [];
    const delegate = createNativeFetch(
      requests,
      [nativeEnvelope(1, { type: "status", status: "completed" })],
    );
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: model,
      capabilities: defaultCliBridgeCapabilities("pi"),
      fetch: async (url, init) => {
        const response = await delegate(url, init);
        if (!new URL(String(url)).pathname.endsWith("/events")) return response;
        return new Response(await response.text(), {
          status: response.status,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    const environment = await provider.create({
      idempotencyKey: "missing-native-replay-identity",
      profile: { name: "native-pi", harness: "pi" },
    });
    const reference = await environment.dispatch!({
      prompt: "retain exact identity",
      sessionId,
      turnId: "missing-identity-turn",
      executionId: nativeRunId,
    });
    const session = environment.session!(sessionId, {
      controlRef: reference.controlRef,
    });

    await expect(async () => {
      for await (const _event of session.events({ since: "0" })) {
        // The response must fail before any event reaches the caller.
      }
    }).rejects.toThrow("response omitted X-Run-Id");
  });

  it.each(["x-run-provider", "x-run-environment-id"])(
    "rejects a native replay response without %s",
    async (omittedHeader) => {
      const requests: Array<{
        url: string;
        method: string;
        body?: Record<string, unknown>;
        since?: string;
      }> = [];
      const delegate = createNativeFetch(
        requests,
        [nativeEnvelope(1, { type: "status", status: "completed" })],
      );
      const provider = createCliBridgeProvider({
        baseUrl,
        defaultModel: model,
        capabilities: defaultCliBridgeCapabilities("pi"),
        fetch: async (url, init) => {
          const response = await delegate(url, init);
          if (!new URL(String(url)).pathname.endsWith("/events")) return response;
          const headers = new Headers(response.headers);
          headers.delete(omittedHeader);
          return new Response(await response.text(), {
            status: response.status,
            headers,
          });
        },
      });
      const environment = await provider.create({
        idempotencyKey: `partial-native-replay-${omittedHeader}`,
        profile: { name: "native-pi", harness: "pi" },
      });
      const reference = await environment.dispatch!({
        prompt: "retain exact identity",
        sessionId,
        turnId: `partial-${omittedHeader}`,
        executionId: nativeRunId,
      });
      const session = environment.session!(sessionId, {
        controlRef: reference.controlRef,
      });

      await expect(async () => {
        for await (const _event of session.events({ since: "0" })) {
          // The response must fail before any event reaches the caller.
        }
      }).rejects.toThrow("response omitted exact run coordinates");
    },
  );

  it.each([
    { permission: true },
    { permission: false },
    { question: false },
  ] as Readonly<Record<string, boolean>>[])("rejects unsupported interaction posture before the one-shot chat route: %j", async (interactions) => {
    const requests: string[] = [];
    const provider = createCliBridgeProvider({
      baseUrl,
      defaultModel: "codex/model",
      fetch: async (url, init) => {
        requests.push(`${init?.method ?? "GET"} ${String(url)}`);
        return new Response("data: [DONE]\n\n", {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "x-run-id": "unsupported-run",
            "x-run-request-digest": canonicalCandidateDigest("unsupported-run"),
          },
        });
      },
    });
    const environment = await provider.create({
      idempotencyKey: "unsupported-environment",
      profile: { name: "codex", harness: "codex" },
    });

    await expect(environment.dispatch!({
      prompt: "one shot",
      sessionId: "unsupported-session",
      executionId: "unsupported-run",
      turnId: "unsupported-turn",
      interactions,
    })).rejects.toThrow(/does not advertise requested interaction kind/);

    expect(requests).toHaveLength(0);
    expect(environment.respondToInteraction).toBeUndefined();
  });
});
