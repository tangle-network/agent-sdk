import { createServer } from "node:http";
import { expect, it, onTestFinished } from "vitest";
import { Sandbox } from "@tangle-network/sandbox";
import { createTangleProvider } from "./index.js";
import { RETAINED_DEPLOYMENT_DOCUMENT } from "./retained-control-test-helpers.js";

const ID = "sandbox-1";

/** A Sandbox API that stops and resumes one sandbox, behind the real SDK over HTTP. */
async function sandboxApi() {
  const state = { status: "running", payerHasMoney: true, changes: [] as string[] };
  let baseUrl = "";
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://fixture").pathname;
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const sandbox = () => ({
      id: ID, status: state.status, createdAt: new Date(0).toISOString(),
      ...(state.status !== "running" ? {} : {
        filesystemIncarnationId: "11111111-1111-4111-8111-111111111111",
        filesystemIncarnationProvenance: "fresh", filesystemIncarnationReadiness: "ready",
        connection: { runtimeUrl: `${baseUrl}/v1/sandboxes/${ID}/runtime`, authToken: "fixture-runtime-token", edgeStatus: "ready" },
      }),
    });
    if (path === "/v1/backends") return answer(200, { backends: [], timestamp: new Date(0).toISOString() });
    if (path === `/v1/sandboxes/${ID}`) return answer(200, sandbox());
    if (path === `/v1/sandboxes/${ID}/stop` || path === `/v1/sandboxes/${ID}/resume`) {
      const resumes = path.endsWith("/resume");
      if (resumes && !state.payerHasMoney) {
        return answer(402, { error: { code: "INSUFFICIENT_BALANCE", message: "The balance is too low to start this sandbox" } });
      }
      state.status = resumes ? "running" : "stopped";
      state.changes.push(state.status);
      return answer(200, sandbox());
    }
    if (path.endsWith("/capabilities") && state.status === "running") return answer(200, RETAINED_DEPLOYMENT_DOCUMENT);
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
  await environment!.sleep!();
  expect(state.status).toBe("stopped");

  // The platform's refusal reaches the caller, and the sandbox sleeps on.
  state.payerHasMoney = false;
  await expect(environment!.wake!()).rejects.toMatchObject({ status: 402 });
  expect(state.status).toBe("stopped");

  // A caller that restarted has a new handle.
  state.payerHasMoney = true;
  const found = await createTangleProvider({ client: client() }).get!(ID);
  await found!.wake!();
  expect(found!.id).toBe(environment!.id);
  // The first handle still holds the old status, and the sandbox runs: nothing is resumed twice.
  await environment!.wake!();
  expect(state.changes).toEqual(["stopped", "running"]);

  const disposable = await createTangleProvider({ client: client(), ephemeral: true }).get!(ID);
  expect(disposable!.sleep ?? disposable!.wake).toBeUndefined();
}, 30_000);
