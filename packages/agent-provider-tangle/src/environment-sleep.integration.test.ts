import { createServer } from "node:http";
import { expect, it, onTestFinished } from "vitest";
import { Sandbox } from "@tangle-network/sandbox";
import { createTangleProvider } from "./index.js";
import { RETAINED_DEPLOYMENT_DOCUMENT } from "./retained-control-test-helpers.js";

const ID = "sandbox-1";
const FILES = "11111111-1111-4111-8111-111111111111";
const EMPTY_DISK = "22222222-2222-4222-8222-222222222222";
const BACKUP = "33333333-3333-4333-8333-333333333333";
const CAME_FROM: Record<string, string> = { [FILES]: "fresh", [EMPTY_DISK]: "unknown", [BACKUP]: "restored" };

const CONTAINER = {
  hostId: "fixture-host", containerId: "a".repeat(64), imageId: `sha256:${"b".repeat(64)}`,
  bundleRevision: "c".repeat(40), bundleChecksum: `sha256:${"d".repeat(64)}`,
};

/** A Sandbox API that stops and resumes one sandbox and takes turns, behind the real SDK over HTTP. */
async function sandboxApi() {
  const state = {
    status: "running", payerHasMoney: true, stops: true, starts: true, readsUntilStopped: 0, changes: [] as string[],
    metadata: {} as Record<string, unknown>, turns: [] as Record<string, unknown>[],
    unavailableRoute: undefined as "backend" | "capabilities" | undefined,
    files: FILES as string | undefined,
    suspendedAt: undefined as string | undefined,
    /** What the sandbox has after its next resume. */
    afterResume: FILES as string | undefined,
  };
  let baseUrl = "";
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://fixture").pathname;
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const sandbox = () => ({
      id: ID, status: state.status, createdAt: new Date(0).toISOString(), metadata: state.metadata, suspendedAt: state.suspendedAt,
      // The platform reports an accepted stop as `stopped`, and its phase says whether it is done.
      ...(state.status !== "stopped" ? {} : { lifecycleState: state.readsUntilStopped > 0 ? "suspending" : "suspended" }),
      // The platform names the files of a stopped sandbox as well.
      ...(state.files === undefined ? {} : {
        filesystemIncarnationId: state.files,
        filesystemIncarnationProvenance: CAME_FROM[state.files], filesystemIncarnationReadiness: "ready",
      }),
      ...(state.status !== "running" ? {} : {
        connection: { runtimeUrl: `${baseUrl}/v1/sandboxes/${ID}/runtime`, authToken: "fixture-runtime-token", edgeStatus: "ready" },
        captureProof: CONTAINER,
      }),
    });
    if (path === "/v1/backends") return answer(200, { backends: [{
      type: "codex", name: "Codex", description: "HTTP fixture", callerCredentialOnly: false,
      capabilities: { streaming: true, toolUse: true, reasoning: true, multimodal: false, imageInput: false,
        contextWindow: 128_000, mcp: true, sessions: true, configurable: true, interactions: [] },
    }], timestamp: new Date(0).toISOString() });
    if (path === `/v1/sandboxes/${ID}`) {
      const read = sandbox();
      if (state.status === "stopped" && state.readsUntilStopped > 0) state.readsUntilStopped -= 1;
      return answer(200, read);
    }
    if (path === `/v1/sandboxes/${ID}/stop` || path === `/v1/sandboxes/${ID}/resume`) {
      const resumes = path.endsWith("/resume");
      if (resumes && !state.payerHasMoney) {
        return answer(402, { error: { code: "INSUFFICIENT_BALANCE", message: "The balance is too low to start this sandbox" } });
      }
      if (!resumes && !state.stops) return answer(200, sandbox());
      if (resumes && !state.starts) {
        state.status = "failed";
        state.changes.push(state.status);
        return answer(500, { error: { code: "OPERATION_FAILED", message: "The host could not start the sandbox" } });
      }
      state.status = resumes ? "running" : "stopped";
      state.suspendedAt = resumes ? undefined : new Date(1).toISOString();
      if (resumes) state.files = state.afterResume;
      state.changes.push(state.status);
      return answer(200, sandbox());
    }
    if (state.status !== "running") return answer(503, { error: { code: "SANDBOX_STOPPED", message: "The sandbox is stopped" } });
    if (state.unavailableRoute && path.endsWith(`/${state.unavailableRoute}`)) {
      return answer(503, { error: { code: "UNAVAILABLE", message: "Discovery is unavailable" } });
    }
    const backend = state.metadata.modelCredentials === undefined ? "codex" : "claude-code";
    if (path.endsWith("/backend")) return answer(200, { type: backend });
    if (path.endsWith("/capabilities")) return answer(200, {
      ...RETAINED_DEPLOYMENT_DOCUMENT, cliAuthReferences: true,
      nativeSessionCaptureVersion: 2, nativeSessionCaptureHarnesses: [backend],
    });
    // No earlier turn has this id.
    if (path.endsWith("/messages/turns")) return response.writeHead(204).end();
    if (path.endsWith("/agents/run/stream")) {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { sessionId, runControlRef, ...turn } = JSON.parse(body);
      state.turns.push(turn);
      const started = { sessionId, executionId: runControlRef.executionId, runControlRef };
      response.writeHead(200, { "content-type": "text/event-stream" });
      return response.end(`event: execution.started\ndata: ${JSON.stringify(started)}\n\n`);
    }
    return answer(404, { error: { code: "NOT_FOUND", message: "unknown route" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing HTTP fixture address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  const client = () => new Sandbox({ baseUrl, apiKey: "fixture-key" });
  return { state, client };
}

it("stops a sandbox and resumes it under the same id, also from another process", async () => {
  const { state, client } = await sandboxApi();
  const environment = await createTangleProvider({ client: client() }).get!(ID);
  const kept = await environment!.sleep!();
  expect(state.status).toBe("stopped");
  expect(kept).toEqual({ filesystemId: FILES });

  // A caller that restarted has a new handle. It cannot dispatch after a refused wake.
  const found = await createTangleProvider({ client: client() }).get!(ID);
  expect(found!.dispatch).toBeUndefined();
  state.payerHasMoney = false;
  await expect(found!.wake!(kept)).rejects.toMatchObject({ status: 402 });
  expect(state.status).toBe("stopped");
  expect(found!.dispatch).toBeUndefined();

  // Resume succeeds, but live discovery fails. The same handle can retry without another resume.
  state.payerHasMoney = true;
  for (const route of ["backend", "capabilities"] as const) {
    state.unavailableRoute = route;
    await expect(found!.wake!(kept)).rejects.toMatchObject({ status: 503 });
    expect(state.status).toBe("running");
    expect(found!.dispatch).toBeUndefined();
  }
  state.unavailableRoute = undefined;
  expect(await found!.wake!(kept)).toEqual({ files: "same", ...kept });
  expect(found!.capabilities?.streaming.detach).toBe(true);
  expect(found!.capabilities?.profile.systemPrompt).toEqual({ replace: true, append: false });
  const turn = await found!.dispatch!({ prompt: "Continue the work", sessionId: "retained-session", turnId: "after-wake" });
  expect(turn.id).toBe("retained-session");
  expect(turn.controlRef).toBeDefined();
  expect(found!.session!(turn.id, { controlRef: turn.controlRef! }).id).toBe(turn.id);
  expect(found!.id).toBe(environment!.id);
  // The first handle still holds the old status, and the sandbox runs: nothing is resumed twice.
  await environment!.wake!(kept);
  expect(state.changes).toEqual(["stopped", "running"]);

  const disposable = await createTangleProvider({ client: client(), ephemeral: true }).get!(ID);
  expect(disposable!.sleep ?? disposable!.wake).toBeUndefined();
}, 30_000);

it("refuses a sandbox that comes back with an empty disk", async () => {
  const { state, client } = await sandboxApi();
  const environment = await createTangleProvider({ client: client() }).get!(ID);
  const kept = await environment!.sleep!();
  const refusal = { name: "EnvironmentProviderError", code: "conflict", retryable: false };

  state.afterResume = EMPTY_DISK;
  await expect(environment!.wake!(kept)).rejects.toMatchObject({ ...refusal, message: expect.stringContaining(EMPTY_DISK) });
  expect(state.changes).toEqual(["stopped", "running"]);

  // It runs by now, so a caller that restarted knows only by the name it stored.
  const found = await createTangleProvider({ client: client() }).get!(ID);
  await expect(found!.wake!(kept)).rejects.toMatchObject(refusal);
  expect(state.changes).toEqual(["stopped", "running"]);

  // One that no longer names its files proves nothing.
  state.files = undefined;
  await expect(found!.wake!(kept)).rejects.toMatchObject(refusal);
}, 30_000);

it("says when a sandbox was rebuilt from its backup, also to a caller that restarted", async () => {
  const { state, client } = await sandboxApi();
  const environment = await createTangleProvider({ client: client() }).get!(ID);
  const kept = await environment!.sleep!();
  state.afterResume = BACKUP;
  const rebuilt = { files: "restored", filesystemId: BACKUP };
  expect(await environment!.wake!(kept)).toEqual(rebuilt);

  // Its process ended before it could store the new name, so it asks with the old one again.
  const found = await createTangleProvider({ client: client() }).get!(ID);
  expect(await found!.wake!(kept)).toEqual(rebuilt);
  expect(await found!.wake!({ filesystemId: BACKUP })).toEqual({ ...rebuilt, files: "same" });
  expect(state.changes).toEqual(["stopped", "running"]);
}, 30_000);

it("does not call a sandbox stopped that still runs", async () => {
  const { state, client } = await sandboxApi();
  const environment = await createTangleProvider({ client: client(), readyTimeoutMs: 1_500 }).get!(ID);
  const unconfirmed = { name: "EnvironmentProviderError", code: "transport", retryable: true };
  state.stops = false;
  await expect(environment!.sleep!()).rejects.toMatchObject(unconfirmed);

  // An accepted stop is no proof: the sandbox is still stopping.
  state.stops = true;
  state.readsUntilStopped = Number.POSITIVE_INFINITY;
  await expect(environment!.sleep!()).rejects.toMatchObject({ ...unconfirmed, message: expect.stringContaining("suspending") });

  state.readsUntilStopped = 1;
  expect(await environment!.sleep!()).toEqual({ filesystemId: FILES });
  expect(state.readsUntilStopped).toBe(0);
}, 30_000);

it("offers neither operation when the platform does not name the sandbox's files", async () => {
  const { state, client } = await sandboxApi();
  state.files = undefined;
  const environment = await createTangleProvider({ client: client() }).get!(ID);
  expect(environment!.sleep ?? environment!.wake).toBeUndefined();
}, 30_000);

it.each([
  ["the router", {}],
  // A sandbox with a subscription cannot prove while it sleeps that it takes the credential.
  ["a subscription", { modelCredentials: { cliAuth: { account: "research", secretEnv: "RESEARCH", format: "token" } } }],
])("takes a turn on %s after a wake by a caller that restarted", async (_payer, metadata) => {
  const { state, client } = await sandboxApi();
  state.metadata = metadata;
  const first = await createTangleProvider({ client: client() }).get!(ID);
  const kept = await first!.sleep!();

  const provider = createTangleProvider({ client: client() });
  const asleep = await provider.get!(ID);
  expect(await asleep!.wake!(kept)).toEqual({ files: "same", ...kept });

  const awake = await provider.get!(ID);
  const turn = await awake!.dispatch!({ prompt: "go on", turnId: "worker:1" });
  expect(turn.metadata).toMatchObject({ dispatched: true });
  expect(awake!.session!(turn.id).id).toBe(turn.id);
  expect(state.turns).toHaveLength(1);
  expect(state.changes).toEqual(["stopped", "running"]);
}, 30_000);

it("starts no turn on a subscription before the sandbox has proven that it takes the credential", async () => {
  const { state, client } = await sandboxApi();
  state.metadata = { modelCredentials: { cliAuth: { account: "research", secretEnv: "RESEARCH", format: "token" } } };
  const provider = createTangleProvider({ client: client() });
  const kept = await (await provider.get!(ID))!.sleep!();
  const found = await provider.get!(ID);
  expect(found!.dispatch).toBeUndefined();
  await expect((async () => {
    for await (const _event of found!.stream({ prompt: "go on" })) { /* none */ }
  })()).rejects.toThrow(/does not prove native credential/);
  expect(state.turns).toEqual([]);

  await found!.wake!(kept);
  expect((await found!.dispatch!({ prompt: "go on", turnId: "worker:1" })).metadata).toMatchObject({ dispatched: true });
}, 30_000);

it.each([
  ["any sandbox", false, {}],
  ["one that must prove native capture", true, {}],
  ["one on a subscription", false, { modelCredentials: { cliAuth: { account: "research", secretEnv: "RESEARCH", format: "token" } } }],
])("keeps the files of %s whose start failed within reach", async (_which, requireNativeSessionCapture, metadata) => {
  const { state, client } = await sandboxApi();
  state.metadata = metadata;
  const kept = await (await createTangleProvider({ client: client() }).get!(ID))!.sleep!();
  state.starts = false;
  // A caller that restarted, before and after the host failed to start it.
  const provider = createTangleProvider({ client: client(), requireNativeSessionCapture });
  const first = await createTangleProvider({ client: client() }).get!(ID);
  await expect(first!.wake!(kept)).rejects.toMatchObject({ status: 500 });
  expect(state.status).toBe("failed");

  const failed = await provider.get!(ID);
  expect(await failed!.status()).toBe("failed");
  expect(failed!.dispatch).toBeUndefined();
  const asked = state.changes.length;
  await expect(failed!.wake!(kept)).rejects.toMatchObject({ status: 500 });
  expect(state.changes.length).toBeGreaterThan(asked);

  state.starts = true;
  expect(await failed!.wake!(kept)).toEqual({ files: "same", ...kept });
  expect(await failed!.status()).toBe("running");
  expect((await failed!.dispatch!({ prompt: "go on", turnId: "worker:1" })).metadata).toMatchObject({ dispatched: true });
}, 60_000);

it("does not find a sandbox that failed without a stop, or that was deleted", async () => {
  const { state, client } = await sandboxApi();
  const provider = createTangleProvider({ client: client() });
  // Runtime replaces it: it never started, or it failed while it ran.
  state.status = "failed";
  expect(await provider.get!(ID)).toBe(null);

  state.status = "deleted";
  state.suspendedAt = new Date(1).toISOString();
  expect(await provider.get!(ID)).toBe(null);
}, 30_000);
