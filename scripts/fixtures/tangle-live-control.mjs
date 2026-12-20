import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  AgentExactRunControlRefSchema,
  agentRunCancellationRequestDigest,
  interactionResponseCommandDigest,
  workspaceCheckpointRequestDigest,
  workspaceForkRequestDigest,
} from "@tangle-network/agent-interface";
import { workspaceCwdPathForBase } from "@tangle-network/agent-interface/environment-provider";
import { runSessionReplayConformance, runWorkspaceBranchingConformance } from "@tangle-network/agent-provider-testkit";
import { createTangleProvider } from "@tangle-network/agent-provider-tangle";
import { Sandbox } from "@tangle-network/sandbox";

const PROVIDER = "tangle-sandbox";
const OWNER = "agent-sdk-upstream-evidence";
// The evidence key may call only tangle/canary-echo, which the Router answers
// by script at zero tokens (tangle-router lib/synthetic-models.ts): "Reply with
// exactly <text>" answers <text>, and "Call the tool <name> with exactly
// <json>" makes that one call, then answers "Tool <name> returned: <result>".
// The evidence proves the provider's controls, not a model's judgment.
export const LIVE_MODEL_POLICY = Object.freeze({
  provider: "tangle-router",
  id: "tangle/canary-echo",
  credentialSource: "api-key",
  // What the sandbox reports for this request (production, 2026-12-07).
  effective: Object.freeze({ mode: "api", provider: "openai-compat", model: "tangle/canary-echo" }),
  // Older pinned workflows set these. They cannot select the model.
  // Record any legacy values beside the effective model in the evidence.
  ignoredEnvironment: ["TANGLE_MODEL_PROVIDER", "TANGLE_MODEL"],
});
const effectiveModels = [];
const DEFAULT_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 500;
const ABSENCE_ATTEMPTS = 20;
const EVIDENCE_REPOSITORY_URL =
  "https://github.com/tangle-network/agent-sdk.git";
const EVIDENCE_REPOSITORY_REF = "main";
const NESTED_WORKSPACE_CWD = "packages/agent-interface";

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/**
 * The commands the permission legs hold. Each prints a marker its own text
 * does not contain, so only a command that ran can produce it.
 */
export const HELD_COMMANDS = {
  granted: { command: "echo UP09_PERMISSION_$((6*7))", output: "UP09_PERMISSION_42" },
  denied: { command: "echo UP09_DENIED_$((6*7))", output: "UP09_DENIED_42" },
  cancelled: { command: "echo UP09_CANCEL_$((6*7))", output: "UP09_CANCEL_42" },
};

/**
 * One scripted native bash call. Hosted OpenCode offers the model no
 * permission tool (its request carries only the native tools); under bash
 * "ask" its tool.execute.before hook holds the call and raises the permission
 * interaction until the owner answers.
 */
export function permissionPrompt(command) {
  return `Call the tool bash with exactly ${JSON.stringify({ command, description: "Run the UP-09 permission marker" })}`;
}

/**
 * Whether the scripted model's answer carries the held command's own output.
 * A refusal, or an echo of the command's text, carries no output marker.
 */
export function heldCommandRan(text, output) {
  if (typeof text !== "string") return false;
  const echo = text.indexOf("Tool bash returned:");
  return echo >= 0 && text.indexOf(output, echo) >= 0;
}

/** The owner reviews the exact call: a bash tool subject naming this command. */
export function assertHeldSubject(request, command) {
  assert.equal(request.kind, "permission");
  assert.equal(request.subject?.type, "tool");
  assert.equal(request.subject?.toolName, "bash");
  assert.equal(
    request.subject?.input?.command,
    command,
    "the permission interaction did not carry the exact held command",
  );
}

/** The workflow's model variables, recorded and never used. */
export function ignoredModelEnvironment(environment = process.env) {
  return Object.fromEntries(
    LIVE_MODEL_POLICY.ignoredEnvironment.map((name) => [name, environment[name] ?? null]),
  );
}

/**
 * The Router's public model list leaves out its synthetic model, so no price
 * catalog names it. Every turn is scripted at zero tokens, and the evidence
 * key is capped at $1 and allowed only this model.
 */
export function liveModelRates() {
  return {
    model: LIVE_MODEL_POLICY.id,
    source: "tangle-router synthetic model, scripted replies at zero tokens",
  };
}

// The released SDK controls its own dispatches. Also restrict the child key
// Platform will mint, so a changed runtime cannot fall back to a paid model.
export async function verifySyntheticKey(apiKey, origin = "https://id.tangle.tools") {
  if (origin !== "https://id.tangle.tools" && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
    throw new Error("Unexpected Platform origin");
  }
  const response = await fetch(`${origin}/v1/keys/sandbox-router-models`, {
    headers: { authorization: `Bearer ${apiKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const allowed = response.ok ? (await response.json())?.data?.allowedModels : undefined;
  if (!Array.isArray(allowed) || allowed.length !== 1 || allowed[0] !== LIVE_MODEL_POLICY.id) {
    throw new Error("Sandbox evidence requires a synthetic-only key");
  }
}

function sandboxClient() {
  return new Sandbox({
    apiKey: requiredEnvironment("TANGLE_API_KEY"),
    trustLocalCliAuth: false,
    baseUrl: requiredEnvironment("TANGLE_SANDBOX_URL"),
    timeoutMs: DEFAULT_TIMEOUT_MS,
  });
}

function provider(defaultBackend = "opencode") {
  const client = sandboxClient();
  const base = createTangleProvider({
    client, defaultBackend, name: PROVIDER, mapCreateInput: mapLiveCreateInput,
  });
  return {
    ...base,
    async create(input) {
      const environment = await base.create(input);
      try {
        effectiveModels.push(await proveLiveModelConfig(client, environment.id));
        return environment;
      } catch (error) {
        try { await destroyAndConfirm(environment); }
        catch (cleanupError) { throw new AggregateError([error, cleanupError], "Native model guard and cleanup failed"); }
        throw error;
      }
    },
  };
}

function profile(name, harness, permissions) {
  const modelConfiguration = configuredModel();
  return {
    name,
    harness,
    tools: { bash: true },
    model: {
      provider: modelConfiguration.provider,
      default: modelConfiguration.id,
      small: modelConfiguration.id,
      metadata: { credentialSource: LIVE_MODEL_POLICY.credentialSource },
    },
    ...(permissions === undefined ? {} : { permissions }),
  };
}

function configuredModel() {
  return {
    ...LIVE_MODEL_POLICY,
    requested: LIVE_MODEL_POLICY.id,
  };
}

export function mapLiveCreateInput(input) {
  for (const key of Object.keys(input)) {
    assert(["profile", "backend", "workspace", "name", "idempotencyKey", "metadata", "signal"].includes(key),
      `Unsupported live fixture input ${key}`);
  }
  assert.equal(input.backend, "opencode");
  assert.equal(input.profile?.harness, "opencode");
  assert.deepEqual(input.profile.model, {
    provider: LIVE_MODEL_POLICY.provider,
    default: LIVE_MODEL_POLICY.id,
    small: LIVE_MODEL_POLICY.id,
    metadata: { credentialSource: LIVE_MODEL_POLICY.credentialSource },
  });
  const workspace = input.workspace;
  for (const key of Object.keys(workspace)) {
    assert(["environment", "repoUrl", "gitRef", "cwd"].includes(key), `Unsupported live fixture workspace ${key}`);
  }
  assert.equal(workspace.environment, "universal");
  assert.equal(workspace.repoUrl, EVIDENCE_REPOSITORY_URL);
  assert.equal(workspace.gitRef, EVIDENCE_REPOSITORY_REF);
  const cwd = workspaceCwdPathForBase(workspace.cwd, "repository", "Tangle evidence");
  return {
    environment: workspace.environment,
    git: { url: workspace.repoUrl, ref: workspace.gitRef },
    ...(cwd === undefined ? {} : { cwd }),
    name: input.name,
    idempotencyKey: input.idempotencyKey,
    metadata: input.metadata,
    secrets: [],
    backend: {
      type: "opencode",
      profile: input.profile,
      model: { provider: LIVE_MODEL_POLICY.provider, model: LIVE_MODEL_POLICY.id },
    },
  };
}

export async function proveLiveModelConfig(client, environmentId) {
  const response = await client.fetch(`/v1/sandboxes/${encodeURIComponent(environmentId)}/runtime/config/config?backend=opencode`);
  assert.equal(response.ok, true, `Sandbox model configuration read failed (${response.status})`);
  const observed = (await response.json()).model;
  assert.deepEqual(observed, { ...LIVE_MODEL_POLICY.effective },
    "Effective sandbox model must be the evidence key's scripted model before inference");
  return { environmentId, effective: observed, servedIdentity: "not-proved-by-config" };
}

function sourceInput(proofId, purpose, options = {}) {
  const backend = options.backend ?? "opencode";
  return {
    profile: profile(`${purpose}-${proofId}`, backend, options.permissions),
    backend,
    workspace: {
      environment: "universal",
      repoUrl: EVIDENCE_REPOSITORY_URL,
      gitRef: EVIDENCE_REPOSITORY_REF,
      ...(options.cwd === undefined
        ? {}
        : { cwd: { base: "repository", path: options.cwd } }),
    },
    name: `${purpose}-${proofId}`,
    idempotencyKey: `${purpose}-${proofId}`,
    metadata: { owner: OWNER, proofId, purpose },
  };
}

async function workspaceCwdObservation(environment) {
  assert.equal(typeof environment.exec, "function");
  const result = await environment.exec(
    "printf '%s\\n' \"$(pwd)\" \"$(git rev-parse --show-toplevel)\" \"$(git rev-parse --show-prefix)\"",
  );
  assert.equal(result.exitCode, 0, `workspace cwd probe failed: ${result.stderr}`);
  assert(result.stdout.endsWith("\n"), "workspace cwd probe omitted its final line");
  const lines = result.stdout.slice(0, -1).split("\n");
  assert.equal(lines.length, 3, `workspace cwd probe returned ${JSON.stringify(result.stdout)}`);
  const [cwd, repositoryRoot, repositoryPrefix] = lines;
  assert(cwd, "workspace cwd probe returned no current directory");
  assert(repositoryRoot, "workspace cwd probe returned no repository root");
  assert(repositoryPrefix !== undefined, "workspace cwd probe returned no repository prefix");
  return { cwd, repositoryRoot, repositoryPrefix };
}

async function proveWorkspaceCwd(environment, expectedCwd) {
  const observed = await workspaceCwdObservation(environment);
  if (expectedCwd === undefined) {
    assert.equal(observed.cwd, observed.repositoryRoot);
    assert.equal(observed.repositoryPrefix, "");
  } else {
    assert.equal(observed.repositoryPrefix, `${expectedCwd}/`);
    assert.notEqual(observed.cwd, observed.repositoryRoot);
  }
  return {
    expected: expectedCwd ?? ".",
    observed,
  };
}

function exactControlRef(reference) {
  return AgentExactRunControlRefSchema.parse(reference.controlRef);
}

function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function freshEnvironment(environmentId) {
  // Recovery must use the sandbox's identity, not this process's create default.
  const next = provider("codex");
  assert.equal(typeof next.get, "function", "Tangle provider has no get() method");
  return await next.get(environmentId);
}

async function destroyAndConfirm(environment) {
  assert.equal(
    typeof environment.destroy,
    "function",
    `Tangle environment ${environment.id} has no destroy() method`,
  );
  await environment.destroy();
  for (let attempt = 0; attempt < ABSENCE_ATTEMPTS; attempt += 1) {
    if ((await freshEnvironment(environment.id)) === null) return;
    await pause(POLL_INTERVAL_MS);
  }
  throw new Error(`Tangle environment ${environment.id} remained after cleanup`);
}

async function withOwnedEnvironment(input, operation) {
  const environmentProvider = provider();
  let environment;
  let operationError;
  try {
    environment = await environmentProvider.create(input);
    return await operation({ environment, environmentProvider });
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    if (environment !== undefined) {
      try {
        await destroyAndConfirm(environment);
      } catch (cleanupError) {
        throw new AggregateError(
          operationError === undefined
            ? [cleanupError]
            : [operationError, cleanupError],
          operationError === undefined
            ? "Tangle evidence cleanup failed"
            : "Tangle evidence and cleanup failed",
        );
      }
    }
  }
}

async function waitForEvent(session, predicate, label) {
  const signal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const observed = [];
  try {
    for await (const event of session.events({ signal })) {
      observed.push({
        id: event.id,
        type: event.type,
        normalizedType: event.normalized?.type,
      });
      if (predicate(event)) return event;
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Timed out waiting for ${label}`, { cause: error });
    }
    throw error;
  }
  throw Object.assign(
    new Error(`The retained event stream ended before ${label}`),
    { observed },
  );
}

async function waitForSessionStatus(session, expected, label) {
  const signal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  let observed;
  try {
    while (true) {
      observed = await session.status({ signal });
      if (observed === expected) return observed;
      await pause(POLL_INTERVAL_MS);
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error(
        `Timed out waiting for ${label}; last status=${observed ?? "unknown"}`,
        { cause: error },
      );
    }
    throw error;
  }
}

async function requiredInteraction(session, predicate, label) {
  try {
    return await waitForEvent(session, predicate, label);
  } catch (error) {
    const result = await session
      .result({ signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) })
      .catch((resultError) => ({
        error: resultError instanceof Error ? resultError.message : String(resultError),
      }));
    const summary = {
      observed: error?.observed ?? [],
      result: {
        success: result?.success,
        text:
          typeof result?.text === "string"
            ? result.text.slice(0, 500)
            : undefined,
        error: result?.error,
        metadata: result?.metadata,
      },
    };
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; diagnostics=${JSON.stringify(summary)}`,
      { cause: error },
    );
  }
}

/** `grant` is the answer option the owner picks: "allow_once" or "deny". */
function permissionResponseCommand(request, proofId, operationSuffix, grant = "allow_once") {
  const binding = {
    ...request.binding,
    requestDigest: request.requestDigest,
  };
  const answerField = request.answerSpec.fields[0];
  assert(answerField, "The permission interaction omitted its answer field");
  assert.equal(answerField.type, "select");
  const answer = answerField.options.find((option) => option.value === grant);
  assert(answer, `The permission interaction offered no ${grant} option`);
  const response = {
    id: request.id,
    outcome: "accepted",
    data: { [answerField.name]: [answer.value] },
  };
  return {
    operationId: `up09-response-${operationSuffix}-${proofId}`,
    binding,
    response,
    commandDigest: interactionResponseCommandDigest({ binding, response }),
  };
}

async function resolveSubsequentPermissions(session, since, proofId) {
  assert.equal(typeof since, "string");
  let count = 0;
  const observedTypes = [];
  const observedInteractionKinds = [];
  const terminalFrames = [];
  const signal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  try {
    for await (const event of session.events({ since, signal })) {
      observedTypes.push(event.type);
      if (event.type === "result" || event.type === "done") {
        const data = event.data && typeof event.data === "object" ? event.data : {};
        const outcome = data.outcome && typeof data.outcome === "object" ? data.outcome : {};
        terminalFrames.push({
          type: event.type,
          status: typeof data.status === "string" ? data.status : undefined,
          success: typeof data.success === "boolean" ? data.success : undefined,
          outcomeType: typeof outcome.type === "string" ? outcome.type : undefined,
          outcomeStatus: typeof outcome.status === "string" ? outcome.status : undefined,
          hasInteraction: Object.hasOwn(data, "interaction"),
        });
      }
      const request =
        event.normalized?.type === "interaction" &&
        event.normalized.request.kind === "permission"
          ? event.normalized.request
          : undefined;
      if (event.normalized?.type === "interaction") {
        observedInteractionKinds.push(event.normalized.request.kind);
      }
      if (request === undefined) continue;
      assert.equal(request.subject?.type, "tool");
      assert.equal(request.subject?.toolName, "bash");
      const command = permissionResponseCommand(
        request,
        proofId,
        `followup-${count}`,
      );
      const acknowledgement = await session.respondToInteraction(command);
      assert(
        acknowledgement.status === "accepted" ||
          acknowledgement.status === "already_resolved_same",
        `follow-up permission response was not accepted or replayed: ${acknowledgement.status}`,
      );
      count += 1;
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error("Timed out draining follow-up permission interactions", {
        cause: error,
      });
    }
    throw error;
  }
  return { count, observedTypes, observedInteractionKinds, terminalFrames };
}

/**
 * Reads a denied run to its end. Any event that carries the held command's
 * output means the command ran; a second permission prompt means the deny did
 * not end the call.
 */
async function eventsAfterDeny(session, since, output) {
  assert.equal(typeof since, "string");
  const observedTypes = [];
  const carryingOutput = [];
  const signal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  try {
    for await (const event of session.events({ since, signal })) {
      observedTypes.push(event.type);
      if (JSON.stringify(event).includes(output)) carryingOutput.push(event.type);
      assert.notEqual(
        event.normalized?.type === "interaction" && event.normalized.request.kind,
        "permission",
        `the denied call asked for permission again: ${JSON.stringify(observedTypes)}`,
      );
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error("Timed out reading the denied run to its end", { cause: error });
    }
    throw error;
  }
  return { observedTypes, carryingOutput };
}

async function runRetainedEvidence() {
  const proofId = randomUUID();
  const nestedCwd = await withOwnedEnvironment(
    sourceInput(proofId, "up09-cwd", { cwd: NESTED_WORKSPACE_CWD }),
    async ({ environment }) => {
      const recovered = await freshEnvironment(environment.id);
      assert(recovered, "The environment was not recoverable before inference");
      assert.deepEqual(
        recovered.capabilities.profile.systemPrompt,
        environment.capabilities.profile.systemPrompt,
      );
      assert.deepEqual(recovered.capabilities.interactions, environment.capabilities.interactions);
      assert.equal(typeof recovered.respondToInteraction, "function");
      return proveWorkspaceCwd(recovered, NESTED_WORKSPACE_CWD);
    },
  );
  const replayInput = sourceInput(proofId, "up09-replay", {
    cwd: NESTED_WORKSPACE_CWD,
  });
  const replay = await runSessionReplayConformance({
    name: `tangle-live-replay-${proofId}`,
    createProvider: async () => provider(),
    createInput: replayInput,
    turn: {
      prompt: `Reply with exactly UP09_REPLAY_${proofId.replaceAll("-", "_")}.`,
      sessionId: `up09-replay-session-${proofId}`,
      turnId: `up09-replay-turn-${proofId}`,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    },
    reconnect: async (reference) => {
      const controlRef = exactControlRef(reference);
      const environment = await freshEnvironment(controlRef.environmentId);
      assert(environment, "The retained Tangle environment was not recoverable");
      assert.equal(typeof environment.session, "function");
      return environment.session(reference.id, { controlRef });
    },
  });

  const interactionInput = sourceInput(proofId, "up09-interaction", {
    // OpenCode's own bash call is the proof boundary. Under bash "ask" its
    // tool.execute.before hook holds the call and raises a permission
    // interaction naming the exact command. A grant, answered and replayed
    // after recovery, runs the command; a deny ends the call without running it.
    cwd: NESTED_WORKSPACE_CWD,
    permissions: { bash: "ask" },
  });
  const interaction = await withOwnedEnvironment(
    interactionInput,
    async ({ environment, environmentProvider }) => {
      assert.equal(environment.creation, "created");
      const replayedEnvironment = await environmentProvider.create(interactionInput);
      assert.equal(replayedEnvironment.id, environment.id);
      assert.equal(replayedEnvironment.creation, "replayed");
      assert.equal(typeof environment.dispatch, "function");
      assert.equal(typeof environment.session, "function");

      const reference = await environment.dispatch({
        prompt: permissionPrompt(HELD_COMMANDS.granted.command),
        sessionId: `up09-interaction-session-${proofId}`,
        turnId: `up09-interaction-turn-${proofId}`,
        detach: true,
        interactions: { permission: true },
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      const controlRef = exactControlRef(reference);
      const session = environment.session(reference.id, { controlRef });
      assert.equal(typeof session.respondToInteraction, "function");
      assert.equal(typeof session.cancelRun, "function");

      const event = await requiredInteraction(
        session,
        (candidate) =>
          candidate.normalized?.type === "interaction" &&
          candidate.normalized.request.kind === "permission",
        "a permission interaction",
      );
      const request = event.normalized.request;
      assertHeldSubject(request, HELD_COMMANDS.granted.command);
      const command = permissionResponseCommand(request, proofId, "initial");
      const acknowledgement = await session.respondToInteraction(command);
      assert(
        acknowledgement.status === "accepted" ||
          acknowledgement.status === "already_resolved_same",
        `permission response was not accepted or replayed: ${acknowledgement.status}`,
      );

      const recoveredEnvironment = await freshEnvironment(environment.id);
      assert(recoveredEnvironment, "The interaction environment was not recoverable");
      assert.deepEqual(
        recoveredEnvironment.capabilities.profile.systemPrompt,
        environment.capabilities.profile.systemPrompt,
        "recovery changed prompt capabilities to the provider's create default",
      );
      assert.deepEqual(
        recoveredEnvironment.capabilities.interactions,
        environment.capabilities.interactions,
        "recovery lost or changed the sandbox's interaction capabilities",
      );
      assert.equal(typeof recoveredEnvironment.session, "function");
      const recoveredSession = recoveredEnvironment.session(reference.id, {
        controlRef,
      });
      assert.equal(typeof recoveredSession.respondToInteraction, "function");
      const replayedAcknowledgement = await recoveredSession.respondToInteraction(command);
      assert.equal(replayedAcknowledgement.status, "already_resolved_same");
      assert.equal(replayedAcknowledgement.operationId, acknowledgement.operationId);
      assert.equal(replayedAcknowledgement.commandDigest, acknowledgement.commandDigest);
      assert.deepEqual(replayedAcknowledgement.binding, acknowledgement.binding);
      const followUpPermissions = await resolveSubsequentPermissions(
        recoveredSession,
        event.id,
        proofId,
      );
      const followUpPermissionCount = followUpPermissions.count;
      const result = await recoveredSession.result({
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      assert.equal(
        result.metadata?.terminal,
        true,
        `permission run did not terminate: followUp=${JSON.stringify(followUpPermissions)}; result=${JSON.stringify(result)}`,
      );
      assert.equal(result.success, true);
      assert(
        heldCommandRan(result.text, HELD_COMMANDS.granted.output),
        `the granted command did not run: ${JSON.stringify(result.text)}`,
      );

      const denyReference = await recoveredEnvironment.dispatch({
        prompt: permissionPrompt(HELD_COMMANDS.denied.command),
        sessionId: `up09-deny-session-${proofId}`,
        turnId: `up09-deny-turn-${proofId}`,
        detach: true,
        interactions: { permission: true },
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      const denyControlRef = exactControlRef(denyReference);
      const denySession = recoveredEnvironment.session(denyReference.id, {
        controlRef: denyControlRef,
      });
      const denyEvent = await requiredInteraction(
        denySession,
        (candidate) =>
          candidate.normalized?.type === "interaction" &&
          candidate.normalized.request.kind === "permission",
        "the permission interaction to deny",
      );
      assertHeldSubject(denyEvent.normalized.request, HELD_COMMANDS.denied.command);
      const denial = await denySession.respondToInteraction(
        permissionResponseCommand(denyEvent.normalized.request, proofId, "deny", "deny"),
      );
      assert.equal(denial.status, "accepted", `the deny was not accepted: ${denial.status}`);
      const afterDeny = await eventsAfterDeny(
        denySession,
        denyEvent.id,
        HELD_COMMANDS.denied.output,
      );
      const denyResult = await denySession.result({
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      assert.equal(
        denyResult.metadata?.terminal,
        true,
        `the denied run did not terminate: ${JSON.stringify(afterDeny.observedTypes)}`,
      );
      assert.deepEqual(
        afterDeny.carryingOutput,
        [],
        "the denied command ran: its output reached the run's events",
      );
      assert(
        !heldCommandRan(denyResult.text, HELD_COMMANDS.denied.output),
        `the denied command ran: ${JSON.stringify(denyResult.text)}`,
      );

      const cancelReference = await recoveredEnvironment.dispatch({
        prompt: permissionPrompt(HELD_COMMANDS.cancelled.command),
        sessionId: `up09-cancel-session-${proofId}`,
        turnId: `up09-cancel-turn-${proofId}`,
        detach: true,
        interactions: { permission: true },
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      const cancelControlRef = exactControlRef(cancelReference);
      const cancelSession = recoveredEnvironment.session(cancelReference.id, {
        controlRef: cancelControlRef,
      });
      const cancelEvent = await requiredInteraction(
        cancelSession,
        (candidate) =>
          candidate.normalized?.type === "interaction" &&
          candidate.normalized.request.kind === "permission",
        "the cancellable permission interaction",
      );
      assertHeldSubject(cancelEvent.normalized.request, HELD_COMMANDS.cancelled.command);
      assert.equal(typeof cancelSession.cancelRun, "function");
      const cancellationMaterial = {
        operationId: `up09-cancel-${proofId}`,
        run: cancelControlRef,
        reason: "UP-09 retained cancellation evidence",
      };
      const cancellationRequest = {
        ...cancellationMaterial,
        requestDigest: agentRunCancellationRequestDigest(cancellationMaterial),
      };
      const cancellation = await cancelSession.cancelRun(cancellationRequest);
      assert.equal(cancellation.status, "accepted");
      assert(
        cancellation.effect === "cancel_requested" ||
          cancellation.effect === "cancelled",
        `cancellation did not affect a live run: ${cancellation.effect}`,
      );

      const cancellationEnvironment = await freshEnvironment(environment.id);
      assert(cancellationEnvironment, "The cancelled environment was not recoverable");
      assert.equal(typeof cancellationEnvironment.session, "function");
      const cancellationSession = cancellationEnvironment.session(
        cancelReference.id,
        { controlRef: cancelControlRef },
      );
      assert.equal(typeof cancellationSession.cancelRun, "function");
      const cancellationStatus = await waitForSessionStatus(
        cancellationSession,
        "cancelled",
        "the cancelled session status",
      );
      const cancellationReplay = await cancellationSession.cancelRun(
        cancellationRequest,
      );
      assert.equal(cancellationReplay.status, "replayed");
      assert.equal(cancellationReplay.requestDigest, cancellation.requestDigest);
      assert.deepEqual(cancellationReplay.run, cancellation.run);
      assert.equal(cancellationReplay.effect, cancellation.effect);

      return {
        environmentId: environment.id,
        createReplay: true,
        interactionKind: request.kind,
        interactionResponse: acknowledgement.status,
        interactionReplay: true,
        followUpPermissionCount,
        denial: denial.status,
        cancellation: cancellation.status,
        cancellationEffect: cancellation.effect,
        cancellationStatus,
        cancellationReplay: cancellationReplay.status,
      };
    },
  );

  return {
    proofId,
    requestedModel: configuredModel().requested,
    nestedCwd,
    replay,
    interaction,
    cleanupConfirmed: true,
  };
}

function childLookup(sourceEnvironmentId, kind, request) {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "recover-workspace"],
    {
      encoding: "utf8",
      env: process.env,
      input: JSON.stringify({ sourceEnvironmentId, kind, request }),
      maxBuffer: 10 * 1024 * 1024,
      timeout: DEFAULT_TIMEOUT_MS,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Fresh-process ${kind} lookup failed (exit ${result.status}): ${result.stderr.trim()}`,
    );
  }
  if (process.env.TANGLE_DEBUG_WORKSPACE === "1" && result.stderr.trim()) {
    console.error(result.stderr.trim());
  }
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  if (lines.length !== 1) {
    throw new Error(`Fresh-process ${kind} lookup returned invalid output`);
  }
  return JSON.parse(lines[0]);
}

async function recoverWorkspace() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const next = provider();
  assert.equal(typeof next.workspaceBranching?.forEnvironment, "function");
  const operations = await next.workspaceBranching.forEnvironment(
    input.sourceEnvironmentId,
  );
  assert(operations, "The source workspace branching handle was not recoverable");
  const result =
    input.kind === "checkpoint"
      ? await operations.lookupCheckpoint(input.request)
      : input.kind === "fork"
        ? await operations.lookupFork(input.request)
        : undefined;
  if (result === undefined) throw new Error("Unknown workspace lookup kind");
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function runWorkspaceEvidence() {
  const proofId = randomUUID();
  const input = sourceInput(proofId, "up14-workspace");
  return await withOwnedEnvironment(input, async ({ environment }) => {
    const defaultCwd = await proveWorkspaceCwd(environment);
    assert.equal(typeof environment.dispatch, "function");
    assert.equal(typeof environment.session, "function");
    assert(environment.workspaceBranching, "Tangle did not grant workspace branching");

    const reference = await environment.dispatch({
      prompt: `Reply with exactly UP14_SOURCE_${proofId.replaceAll("-", "_")}.`,
      sessionId: `up14-source-session-${proofId}`,
      turnId: `up14-source-turn-${proofId}`,
      detach: true,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    const source = exactControlRef(reference);
    const sourceSession = environment.session(reference.id, { controlRef: source });
    const sourceResult = await sourceSession.result({
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    assert.equal(sourceResult.metadata?.terminal, true);
    assert.equal(typeof environment.write, "function");
    assert.equal(typeof environment.read, "function");
    const markerPath = `.agent-sdk-upstream-evidence/${proofId}.txt`;
    const sourceMarker = `UP14_WORKSPACE_${proofId}\n`;
    await environment.write(markerPath, sourceMarker);
    assert.equal(await environment.read(markerPath), sourceMarker);

    const checkpointMaterial = {
      source,
      name: `up14-checkpoint-${proofId}`,
      metadata: { owner: OWNER, proofId },
    };
    const checkpointRequest = {
      ...checkpointMaterial,
      idempotencyKey: `up14-checkpoint-${proofId}`,
      requestDigest: workspaceCheckpointRequestDigest(checkpointMaterial),
    };
    let freshProcessLookups = 0;
    let workspaceCopied = false;
    let workspaceIsolated = false;
    let firstCheckpoint;
    let expectedForkEnvironment;
    const base = environment.workspaceBranching;
    const operations = {
      checkpoint: async (request, options) => {
        const result = await base.checkpoint(request, options);
        if (firstCheckpoint === undefined && result.status === "created") {
          firstCheckpoint = result.checkpoint;
        }
        return result;
      },
      lookupCheckpoint: async (request) => {
        freshProcessLookups += 1;
        const result = childLookup(environment.id, "checkpoint", request);
        if (result.status === "not_found") return result;
        if (result.status !== "found") {
          throw new Error(
            `Fresh-process checkpoint lookup did not find the created checkpoint: ${JSON.stringify(result)}`,
          );
        }
        if (firstCheckpoint !== undefined &&
            JSON.stringify(result.checkpoint) !== JSON.stringify(firstCheckpoint)) {
          throw new Error(
            `Fresh-process checkpoint lookup returned different checkpoint material: created=${JSON.stringify(firstCheckpoint)} found=${JSON.stringify(result.checkpoint)}`,
          );
        }
        return result;
      },
      deleteCheckpoint: (request, options) =>
        base.deleteCheckpoint(request, options),
      fork: async (request, options) => {
        const result = await base.fork(request, options);
        if (result.status === "created") {
          expectedForkEnvironment = result.environment;
          const child = await freshEnvironment(result.environment.environmentId);
          assert(child, "The forked Tangle environment was not recoverable");
          assert.equal(typeof child.read, "function");
          assert.equal(typeof child.write, "function");
          workspaceCopied = (await child.read(markerPath)) === sourceMarker;
          assert(workspaceCopied, "The fork omitted the source workspace marker");
          await child.write(markerPath, `UP14_CHILD_${proofId}\n`);
          workspaceIsolated = (await environment.read(markerPath)) === sourceMarker;
          assert(workspaceIsolated, "The fork mutation changed its source workspace");
        }
        return result;
      },
      lookupFork: async (request) => {
        freshProcessLookups += 1;
        const result = childLookup(environment.id, "fork", request);
        if (result.status === "not_found") return result;
        if (result.status !== "found") {
          throw new Error(
            `Fresh-process fork lookup did not find the created fork: ${JSON.stringify(result)}`,
          );
        }
        if (process.env.TANGLE_DEBUG_WORKSPACE === "1") {
          console.error(
            JSON.stringify({
              forkLookup: result,
              expectedForkEnvironment: expectedForkEnvironment,
            }),
          );
        }
        return result;
      },
      destroyFork: (request, options) => base.destroyFork(request, options),
    };
    const report = await runWorkspaceBranchingConformance({
      name: `tangle-live-workspace-${proofId}`,
      operations,
      // A Sandbox fork holds a full restore of its checkpoint, so the provider
      // deletes a checkpoint while a fork lives, as its unit conformance
      // declares (tangle-workspace-branching.test.ts). Known caveat: a
      // last-resort sidecar re-creation of such a fork then fails with
      // SNAPSHOT_NOT_FOUND (agent-container#9388).
      forks: "copies",
      checkpointRequest,
      forkRequest: (checkpoint) => {
        const material = {
          checkpoint,
          name: `up14-fork-${proofId}`,
          placement: { kind: "provider" },
          metadata: { owner: OWNER, proofId },
        };
        return {
          ...material,
          idempotencyKey: `up14-fork-${proofId}`,
          requestDigest: workspaceForkRequestDigest(material),
        };
      },
    });
    assert(workspaceCopied);
    assert(workspaceIsolated);
    assert(freshProcessLookups >= 6);

    assert.equal(await freshEnvironment(report.environmentId), null);

    return {
      proofId,
      requestedModel: configuredModel().requested,
      defaultCwd,
      sourceEnvironmentId: environment.id,
      checkpointId: report.checkpointId,
      forkEnvironmentId: report.environmentId,
      checked: report.checked,
      freshProcessLookups,
      workspaceCopied,
      workspaceIsolated,
      forkAbsent: true,
      cleanupConfirmed: true,
    };
  });
}

async function main() {
  const mode = process.argv[2];
  if (mode === "recover-workspace") {
    await recoverWorkspace();
    return;
  }
  if (mode !== "retained" && mode !== "workspace") {
    throw new Error(`Unknown Tangle evidence mode ${mode}`);
  }
  await verifySyntheticKey(requiredEnvironment("TANGLE_API_KEY"));
  const modelRates = liveModelRates();
  const result =
    mode === "retained"
      ? await runRetainedEvidence()
      : await runWorkspaceEvidence();
  process.stdout.write(`${JSON.stringify({
    ...result,
    modelPolicy: LIVE_MODEL_POLICY,
    ignoredModelEnvironment: ignoredModelEnvironment(),
    modelRates,
    effectiveModels,
  })}\n`);
}

// Node names the entry module by its real path, so a symlinked temp root must compare real paths too.
function isEntryModule() {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isEntryModule()) main().catch((error) => {
  console.error(JSON.stringify({
    modelPolicy: LIVE_MODEL_POLICY,
    ignoredModelEnvironment: ignoredModelEnvironment(),
    effectiveModels,
  }));
  console.error(error?.stack ?? String(error));
  // A conformance failure names the checks that passed before it.
  if (Array.isArray(error?.checked)) {
    console.error(`checks passed before the failure: ${JSON.stringify(error.checked)}`);
  }
  if (error?.cause !== undefined) {
    console.error("caused by:", error.cause?.stack ?? String(error.cause));
  }
  if (error instanceof AggregateError) {
    for (const [index, nested] of error.errors.entries()) {
      console.error(
        `nested error ${index + 1}:`,
        nested?.stack ?? String(nested),
      );
    }
  }
  process.exitCode = 1;
});
