import {
  AgentEnvironmentCapabilitiesSchema,
  AgentEnvironmentGetOptionsSchema,
  createAgentEnvironmentWithIdempotency,
} from "@tangle-network/agent-interface/environment-provider";
import { agentProfileSchema, canonicalCandidateDigest, deepFreeze, harnessTypeSchema } from "@tangle-network/agent-interface";
import type {
  AgentEnvironment,
  AgentEnvironmentCapabilities,
  AgentEnvironmentGetOptions,
  AgentEnvironmentCreateIdempotencyRecord,
  AgentEnvironmentProvider,
  AgentEnvironmentQuery,
  AgentEnvironmentSummary,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import { createTangleExactProcessProvider } from "./exact-process.js";
import {
  capabilitiesForClient,
  defaultTangleSandboxCapabilities,
  narrowTangleCapabilitiesToBackend,
} from "./tangle-capabilities.js";
import { sandboxInstanceAsEnvironment } from "./tangle-environment.js";
import { tangleProfileValidator } from "./tangle-profile-validation.js";
import { TangleCredentialRefusalError } from "./model-credential-capacity.js";
import {
  confidentialVerifierOption,
  createTangleWorkspaceBranching,
} from "./tangle-workspace-branching.js";
import {
  assertCreateInputShape,
  assertMappedCreateOptions,
  assertMappedSecretNames,
  assertNoInlineSecretValues,
  AUTHORED_OUTPUT_BACKEND_METADATA_KEY,
  AUTHORED_OUTPUT_METADATA_KEY,
  MODEL_SEND_BUDGET_METADATA_KEY,
  validateModelSendBudgetRequest,
  captureModelCredentials,
  createOutputSchemaFromInput,
  createRoutingFromProviderOptions,
  NATIVE_RESUME_CHECKPOINT_METADATA_KEY,
  retainedOutputSchemaDigest,
  sandboxOptionsFromCreateInput,
  sandboxOutputSchema,
  sandboxRestoreFromCheckpoint,
} from "./tangle-create-options.js";
import { captureProxySecrets, mergeProxySecrets, proxySecretsFromInput, assertProxySecretAliases, sandboxSecretBindingIdentity, PROXY_SECRETS_METADATA_KEY } from "./tangle-proxy-secrets.js";
import { statusFromUnknown } from "./tangle-environment-values.js";
import { normalizeTangleBackend } from "./tangle-prompt.js";
import { requireNativeCaptureCapability, requireNativeCaptureProof } from "./tangle-native-capture-proof.js";
import { verifyWorkspaceCheckpointDigests } from "./tangle-checkpoint-verify.js";
import {
  awaitSandboxRunning,
  DEFAULT_TANGLE_READY_TIMEOUT_MS,
  servedSandbox,
} from "./tangle-readiness.js";
import { nativeFreeModel, profileCredentialSource, TANGLE_NATIVE_FREE_MODEL, type ProfileCredentialSource } from "./model-credential-source.js";
import { requestedResourceProfile } from "./tangle-resources.js";

import type {
  SandboxInstanceLike,
  TangleProviderOptions,
  TangleModelCredentials,
} from "./tangle-types.js";
import {
  assertBoundedJson,
  attachCleanupHandle,
  awaitWithSignal,
  boundedIdentifier,
  boundedString,
  MAX_LIST_RESULTS,
  PROFILE_AT_ROOT,
  SANDBOX_LIST_PAGE_SIZE,
} from "./tangle-contract-safety.js";

// The installed SDK's profile codec decides whether it can carry this field.
const sandboxSupportsAuthoredOutput = (() => {
  const profile = {
    name: "worker",
    harness: "claude-code",
    outputSchema: { type: "object" },
  };
  try {
    const backend = normalizeTangleBackend({ type: "claude-code", profile });
    return sandboxOutputSchema(backend?.profile) !== undefined;
  } catch {
    return false;
  }
})();

function providerReadyTimeout(options: TangleProviderOptions): number {
  boundedIdentifier(options.name ?? "tangle-sandbox", "Tangle provider name");
  if (options.requireNativeSessionCapture !== undefined && typeof options.requireNativeSessionCapture !== "boolean") {
    throw new Error("Tangle requireNativeSessionCapture must be a boolean");
  }
  if (options.ephemeral !== undefined && typeof options.ephemeral !== "boolean") {
    throw new Error("Tangle ephemeral must be a boolean");
  }
  if (options.ephemeral && options.requireNativeSessionCapture) {
    throw new Error("Tangle ephemeral workspaces cannot require retained native-session capture");
  }
  const timeout = options.readyTimeoutMs ?? DEFAULT_TANGLE_READY_TIMEOUT_MS;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Tangle readyTimeoutMs must be a positive number of milliseconds");
  }
  return timeout;
}

function ephemeralCapabilityCeiling(capabilities: AgentEnvironmentCapabilities, ephemeral: boolean): AgentEnvironmentCapabilities {
  if (!ephemeral) return capabilities;
  return {
    ...capabilities,
    branching: { checkpoint: false, fork: false, confidential: false },
    create: {
      ...capabilities.create,
      workspaceCheckpoint: false,
      workspaceCheckpointVerify: false,
    },
  };
}

function retainedOutputBackend(metadata: SandboxInstanceLike["metadata"]) {
  // Before backend selection was recorded, every authored output used Claude Code.
  const key = metadata?.[AUTHORED_OUTPUT_BACKEND_METADATA_KEY];
  return key === undefined ? "claude-code" : key;
}

// Every deployment that reports structured output includes Claude Code, so only that backend can
// take an authored outputSchema without a catalog report.
function catalogOffersOutputSchema(
  backendType: string,
  backend: Awaited<ReturnType<typeof resolveBackend>>,
): boolean {
  const features = backend?.capabilities;
  return features && "structuredOutput" in features && typeof features.structuredOutput === "boolean"
    ? features.structuredOutput
    : backendType === "claude-code";
}

// Provider-boundary document: client-stage facts only, validated before create or get effects.
function narrowedProviderCapabilities(
  declared: AgentEnvironmentCapabilities,
  options: TangleProviderOptions,
): AgentEnvironmentCapabilities {
  return AgentEnvironmentCapabilitiesSchema.parse(
    capabilitiesForClient(
      declared,
      options.client,
      confidentialVerifierOption(options.confidentialAttestationVerifier),
    ),
  );
}

export function createTangleProvider(
  options: TangleProviderOptions,
): AgentEnvironmentProvider {
  const readyTimeoutMs = providerReadyTimeout(options);
  const resolveModelCredentials = typeof options.modelCredentials === "function"
    ? options.modelCredentials : undefined;
  const modelCredentials = resolveModelCredentials === undefined
    ? captureModelCredentials(options.modelCredentials as TangleModelCredentials | undefined)
    : undefined;
  const mapCreateInput = options.mapCreateInput;
  if ((modelCredentials !== undefined || resolveModelCredentials !== undefined) && mapCreateInput !== undefined) {
    throw new Error("Tangle modelCredentials cannot be combined with mapCreateInput");
  }
  const providerName = options.name ?? "tangle-sandbox";
  const exactProcess = options.exactProcess
    ? createTangleExactProcessProvider({
        client: options.client,
        options: options.exactProcess,
        providerName,
        readyTimeoutMs,
        ...(options.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
      })
    : undefined;
  const resolveDeclaredCapabilities = async (
    backendType: string | undefined,
    retainsOutputSchema = false,
  ): Promise<AgentEnvironmentCapabilities> => {
    const harness = harnessTypeSchema.safeParse(backendType);
    let configured = options.capabilities
      ? typeof options.capabilities === "function"
        ? await options.capabilities()
        : options.capabilities
      : defaultTangleSandboxCapabilities(harness.success ? harness.data : undefined);
    configured = ephemeralCapabilityCeiling(configured, options.ephemeral === true);
    configured = { ...configured, profile: { ...configured.profile },
      ...(configured.create === undefined ? {} : { create: { ...configured.create } }),
    };
    if (!sandboxSupportsAuthoredOutput) delete configured.structuredOutput;
    if (configured.create) {
      if (!validateModelSendBudgetRequest || (!resolveModelCredentials && (!modelCredentials || "cliAuth" in modelCredentials)))
        delete configured.create.modelSendBudget;
      else if (options.capabilities === undefined)
        configured.create.modelSendBudget = true;
    }
    if (configured.create?.workspaceSnapshot === true) {
      throw new Error("Tangle provider does not support portable workspace snapshots in this receiver deployment");
    }
    if (configured.contextTransfer?.attach === true) {
      throw new Error("Tangle context transfer attachment is not qualified by this receiver deployment");
    }
    if (!exactProcess && configured.exactProcess) {
      throw new Error(
        "Tangle capabilities cannot advertise exactProcess without exactProcess configuration",
      );
    }
    const backend =
      configured.interactions === undefined && configured.create?.runtimeAttachments === undefined &&
      configured.turnInput === undefined && !configured.retainedControl?.steer && !configured.sessions.commands &&
      (configured.structuredOutput === undefined || backendType === "claude-code")
        ? undefined
        : await resolveBackend(options.client, backendType);
    // A sandbox that already retains a schema was admitted under it. Its deployment alone decides
    // the reconnect, so a later catalog cannot cut the caller off from paid work.
    if (backendType !== undefined && !retainsOutputSchema && !catalogOffersOutputSchema(backendType, backend)) {
      delete configured.structuredOutput;
    }
    const narrowed = narrowTangleCapabilitiesToBackend(configured, backend, backendType !== undefined);
    return exactProcess
      ? {
          ...narrowed,
          exactProcess: { egress: ["blocked", "strict"] as const },
        }
      : narrowed;
  };
  const resolveCapabilities = async (): Promise<AgentEnvironmentCapabilities> =>
    narrowedProviderCapabilities(await resolveDeclaredCapabilities(options.defaultBackend), options);
  const createRecords = new Map<
    string,
    AgentEnvironmentCreateIdempotencyRecord<AgentEnvironment>
  >();
  const createEnvironment = async (
    input: CreateAgentEnvironmentInput,
  ): Promise<AgentEnvironment> => {
    if (input.workspace?.snapshot !== undefined) {
      throw new Error("Tangle provider does not support portable workspace snapshots in this receiver deployment");
    }
    const parsedWorkspace = assertCreateInputShape(input);
    input.signal?.throwIfAborted();
    assertNoInlineSecretValues(input, parsedWorkspace);
    const requestedRouting = createRoutingFromProviderOptions(input.providerOptions);
    const requestedOutputSchema = createOutputSchemaFromInput(input);
    if (requestedOutputSchema !== undefined && !sandboxSupportsAuthoredOutput) {
      throw new Error("The installed Sandbox SDK does not support authored outputSchema");
    }
    const outputSchemaDigest = requestedOutputSchema === undefined ? undefined : canonicalCandidateDigest(requestedOutputSchema);
    if (Object.hasOwn(input.metadata ?? {}, AUTHORED_OUTPUT_METADATA_KEY) ||
        Object.hasOwn(input.metadata ?? {}, AUTHORED_OUTPUT_BACKEND_METADATA_KEY)) {
      throw new Error("Tangle owns the retained outputSchema metadata");
    }
    if (Object.hasOwn(input.metadata ?? {}, PROXY_SECRETS_METADATA_KEY)) {
      throw new Error("Tangle owns metadata.tangleProxySecrets");
    }
    const requestedProxySecrets = proxySecretsFromInput(input);
    assertProxySecretAliases(requestedProxySecrets, input.env, input.secrets);
    const requestedSecrets = structuredClone(Array.isArray(input.secrets) ? input.secrets : undefined);
    const requestedReason = requestedSecrets?.some((entry) => typeof entry !== "string" && "exposeInBox" in entry) ? input.metadata?.reason : undefined;
    const credentialSource: ProfileCredentialSource = typeof input.profile === "string" ? "router" : profileCredentialSource(input.profile);
    const subscription = credentialSource === "subscription";
    const budget = input.providerOptions?.modelSendBudget;
    if (budget !== undefined && (!subscription || !validateModelSendBudgetRequest)) {
      throw new Error("A model send budget requires a subscription and a receipt-capable Sandbox SDK");
    }
    const requestedBudget = budget === undefined ? undefined : validateModelSendBudgetRequest!(budget, { idempotencyKey: input.idempotencyKey });
    const freeModel = credentialSource === "free" && typeof input.profile !== "string"
      ? nativeFreeModel(input.profile) : undefined;
    if (Object.hasOwn(input.metadata ?? {}, "modelCredentials")) {
      throw new Error("Tangle credential selection owns metadata.modelCredentials");
    }
    if (Object.hasOwn(input.metadata ?? {}, TANGLE_NATIVE_FREE_MODEL) ||
        (freeModel !== undefined && (mapCreateInput !== undefined || requestedRouting !== undefined))) {
      throw new Error("Tangle native free placement owns the exact backend and does not accept routing overrides");
    }
    const explicitCredentialIntent = typeof input.profile !== "string" && input.profile.model?.metadata?.credentialSource !== undefined;
    const availableStaticCredentials = modelCredentials !== undefined &&
      (subscription || (!explicitCredentialIntent && !("cliAuth" in modelCredentials))) ? modelCredentials : undefined;
    if (subscription && availableStaticCredentials === undefined && resolveModelCredentials === undefined) {
      // The same create fails the same way every time, so a caller ends the work instead of trying again.
      throw new TangleCredentialRefusalError(undefined, "Tangle subscription profile requires configured modelCredentials before creation");
    }
    // Validate placement before contacting the account owner; managed profiles never contact it.
    const defaultOptions = mapCreateInput === undefined
      ? sandboxOptionsFromCreateInput(input, options.defaultBackend, parsedWorkspace, availableStaticCredentials, subscription)
      : undefined;
    // A subscription or an explicit api-key profile names the caller's own credential: the resolver selects its stored-secret
    // reference, and the create carries it as backend.model, so the Sandbox runs the harness on that key, never its own.
    const selection = (subscription || credentialSource === "api-key") && resolveModelCredentials !== undefined;
    let selectedCredentials = availableStaticCredentials;
    if (selection) {
      const selected = await awaitWithSignal(
        Promise.resolve(resolveModelCredentials(input)),
        input.signal,
      );
      if (selected === undefined) {
        throw new Error(`Tangle ${credentialSource} modelCredentials resolver must return a selected stored-secret reference`);
      }
      selectedCredentials = captureModelCredentials(selected);
    }
    input.signal?.throwIfAborted();
    if (requestedBudget !== undefined && (!selectedCredentials || "cliAuth" in selectedCredentials)) {
      throw new Error("A model send authorization requires a proxy-held model endpoint");
    }
    const mappedInput = mapCreateInput?.(input) ??
      (selection ? sandboxOptionsFromCreateInput(
        input,
        options.defaultBackend,
        parsedWorkspace,
        selectedCredentials,
        true,
      ) : defaultOptions!);
    const selectedProxySecrets = mergeProxySecrets(requestedProxySecrets,
      selectedCredentials?.proxySecrets);
    const mappedProxySecrets = mergeProxySecrets(selectedProxySecrets, proxySecretsFromInput({ profile: agentProfileSchema.parse(mappedInput.backend?.profile ?? {}), proxySecrets: mappedInput.proxySecrets }));
    if (canonicalCandidateDigest(mappedProxySecrets ?? []) !== canonicalCandidateDigest(selectedProxySecrets ?? [])) throw new Error("Tangle mapped proxy-secret declarations differ from the requested bindings");
    const mappedOptions = { ...mappedInput, backend: normalizeTangleBackend(mappedInput.backend, true), ...(selectedProxySecrets === undefined ? {} : { proxySecrets: selectedProxySecrets }) };
    assertProxySecretAliases(selectedProxySecrets, mappedOptions.env, mappedOptions.secrets);
    if (input.secrets === "all" && mappedOptions.secrets !== "all") throw new Error("Tangle mapped secrets must preserve all selection");
    for (const entry of requestedSecrets ?? []) {
      if (typeof entry === "string") continue;
      if (!Array.isArray(mappedOptions.secrets) || !mappedOptions.secrets.some((selected) => sandboxSecretBindingIdentity(selected) === sandboxSecretBindingIdentity(entry))) {
        throw new Error("Tangle mapped secrets must preserve the requested delivery selection");
      }
    }
    if (requestedReason !== undefined && canonicalCandidateDigest(mappedOptions.metadata?.reason ?? null) !== canonicalCandidateDigest(requestedReason)) throw new Error("Tangle mapped raw consent must preserve its named reason");
    assertMappedCreateOptions(mappedOptions, input);
    const mappedRouting = mappedOptions.backend?.model?.routing;
    if (canonicalCandidateDigest(mappedRouting ?? null) !== canonicalCandidateDigest(requestedRouting ?? null)) {
      throw new Error("Tangle mapped create options must carry exactly the requested providerOptions.routing");
    }
    const mappedOutputSchema = sandboxOutputSchema(mappedOptions.backend?.profile);
    if (canonicalCandidateDigest(mappedOutputSchema ?? null) !== canonicalCandidateDigest(requestedOutputSchema ?? null)) {
      throw new Error("Tangle mapped create options must carry exactly the requested outputSchema");
    }
    const schemaBackend = requestedOutputSchema === undefined ? undefined : mappedOptions.backend?.type;
    if (requestedOutputSchema !== undefined && (schemaBackend === undefined || freeModel !== undefined)) {
      throw new Error("Tangle outputSchema requires a selected native backend");
    }
    if (Object.hasOwn(input.metadata ?? {}, MODEL_SEND_BUDGET_METADATA_KEY) ||
        Object.hasOwn(mappedOptions.metadata ?? {}, MODEL_SEND_BUDGET_METADATA_KEY)) {
      throw new Error("Tangle owns the retained model send budget metadata");
    }
    if (Object.hasOwn(mappedOptions.metadata ?? {}, AUTHORED_OUTPUT_METADATA_KEY) ||
        Object.hasOwn(mappedOptions.metadata ?? {}, AUTHORED_OUTPUT_BACKEND_METADATA_KEY)) {
      throw new Error("Tangle owns the retained outputSchema metadata");
    }
    if (Object.hasOwn(mappedOptions.metadata ?? {}, "modelCredentials") &&
      (!(subscription || selection) || selectedCredentials === undefined ||
        canonicalCandidateDigest(mappedOptions.metadata?.modelCredentials) !== canonicalCandidateDigest(selectedCredentials))) {
      throw new Error("Tangle mapped metadata.modelCredentials must contain its selected subscription reference");
    }
    if (mappedOptions.backend?.profile !== undefined && profileCredentialSource(mappedOptions.backend.profile) !== credentialSource) {
      throw new Error("Tangle mapped create options must preserve the exact profile credential source");
    }
    if (!subscription && mappedOptions.backend?.model?.cliAuth !== undefined) {
      throw new Error("Tangle router profile cannot provision native subscription credentials");
    }
    const createOptions = deepFreeze(structuredClone({
      ...mappedOptions,
      ...(requestedBudget === undefined ? {} : { modelSendBudget: requestedBudget }),
      ...(freeModel === undefined ? {} : {
        backend: {
          ...mappedOptions.backend,
          type: "opencode" as const,
          model: { mode: "cli" as const, provider: "opencode", model: freeModel },
        },
      }),
      ...(options.ephemeral === undefined ? {} : { ephemeral: options.ephemeral }),
      ...(freeModel === undefined && selectedProxySecrets === undefined && outputSchemaDigest === undefined && requestedBudget === undefined ? {} : {
        metadata: {
          ...mappedOptions.metadata,
          ...(requestedBudget === undefined ? {} : { [MODEL_SEND_BUDGET_METADATA_KEY]: requestedBudget }),
          ...(freeModel === undefined ? {} : { [TANGLE_NATIVE_FREE_MODEL]: freeModel }),
          ...(selectedProxySecrets === undefined ? {} : { [PROXY_SECRETS_METADATA_KEY]: selectedProxySecrets }),
          ...(outputSchemaDigest === undefined || schemaBackend === undefined ? {} : {
            [AUTHORED_OUTPUT_METADATA_KEY]: outputSchemaDigest,
            ...(schemaBackend === "claude-code" ? {} : { [AUTHORED_OUTPUT_BACKEND_METADATA_KEY]: schemaBackend }),
          }),
        },
      }),
      ...(options.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
    }));
    if (
      input.idempotencyKey !== undefined &&
      createOptions.idempotencyKey !== input.idempotencyKey
    ) {
      throw new Error(
        "Tangle mapped create options must preserve input idempotencyKey",
      );
    }
    assertMappedSecretNames(createOptions);
    const checkpoint = parsedWorkspace?.checkpoint;
    if (options.ephemeral && checkpoint !== undefined) {
      throw new Error("Tangle ephemeral workspaces cannot restore a retained checkpoint");
    }
    if (checkpoint !== undefined) {
      // A checkpoint names a snapshot this provider took. Another provider's id means nothing to
      // Sandbox, and a mapper that drops the restore would return an empty workspace as if full.
      if (checkpoint.provider !== providerName) {
        throw new Error(`Tangle cannot restore a workspace checkpoint taken by provider "${checkpoint.provider}"`);
      }
      const restore = sandboxRestoreFromCheckpoint(checkpoint);
      if (
        createOptions.fromSnapshot !== restore?.fromSnapshot ||
        createOptions.fromSandboxId !== restore?.fromSandboxId
      ) {
        throw new Error("Tangle mapped create options must preserve the workspace checkpoint");
      }
      if (createOptions.metadata?.[NATIVE_RESUME_CHECKPOINT_METADATA_KEY] !== checkpoint.checkpointId) {
        throw new Error("Tangle mapped create options must preserve the native resume checkpoint binding");
      }
    } else if (createOptions.fromSnapshot !== undefined || createOptions.fromSandboxId !== undefined) {
      throw new Error("Tangle mapped create options restore a snapshot the create input did not name");
    } else if (createOptions.metadata?.[NATIVE_RESUME_CHECKPOINT_METADATA_KEY] !== undefined) {
      throw new Error("Tangle mapped create options claim a native resume checkpoint without a restore");
    }
    if (input.runtimeAttachments !== undefined &&
      (createOptions.backend?.runtimeAttachments === undefined ||
        canonicalCandidateDigest(input.runtimeAttachments) !== canonicalCandidateDigest(createOptions.backend.runtimeAttachments))) {
      throw new Error("Tangle mapped create options must preserve runtime attachments");
    }
    // Backend selection belongs to the create projection. The provider-wide
    // default cannot describe a sandbox that this projection routes elsewhere.
    const declaredCapabilities = await resolveDeclaredCapabilities(createOptions.backend?.type);
    const providerCapabilities = narrowedProviderCapabilities(declaredCapabilities, options);
    if (requestedBudget !== undefined && providerCapabilities.create?.modelSendBudget !== true) {
      throw new Error("The provider cannot verify the requested model send authorization");
    }
    // The deployment's own list needs a live sandbox, so the catalog decides before one is paid for.
    if (requestedOutputSchema !== undefined && providerCapabilities.structuredOutput?.jsonSchema !== true) {
      throw new Error("Tangle outputSchema requires retained native JSON-schema capability" +
        (schemaBackend === "claude-code" ? "" : ` and a Sandbox catalog that reports structuredOutput for ${schemaBackend}`));
    }
    if (checkpoint !== undefined && declaredCapabilities.create?.workspaceCheckpoint !== true) {
      throw new Error("Tangle workspace checkpoint restore is not supported by the declared capabilities");
    }
    const checkpointVerify = parsedWorkspace?.checkpointVerify;
    if (
      checkpointVerify !== undefined &&
      declaredCapabilities.create?.workspaceCheckpointVerify !== true
    ) {
      throw new Error("Tangle workspace checkpoint verify is not supported by the declared capabilities");
    }
    if (createOptions.backend?.runtimeAttachments !== undefined) {
      if (createOptions.backend.type === undefined || declaredCapabilities.create?.runtimeAttachments?.mcp !== true) {
        throw new Error("Tangle runtime attachments are not supported by the selected backend deployment");
      }
    }
    input.signal?.throwIfAborted();
    const captureHarness = options.requireNativeSessionCapture ? createOptions.backend?.type : undefined;
    if (options.requireNativeSessionCapture) {
      if (captureHarness === undefined) {
        throw new Error("Tangle complete native session capture requires an explicit selected backend before create");
      }
      if (typeof input.profile !== "string" && input.profile.harness !== undefined && input.profile.harness !== captureHarness) {
        throw new Error("Tangle native capture selected backend differs from the exact profile harness");
      }
    }
    const createPromise = options.client.create(
      createOptions,
      { timeoutMs: readyTimeoutMs, ...(input.signal ? { signal: input.signal } : {}) },
    );
    let box: Awaited<typeof createPromise>;
    try {
      box = await awaitWithSignal(createPromise, input.signal);
    } catch (error) {
      if (input.signal?.aborted) {
        void createPromise
          .then(async (lateBox) => {
            if (lateBox.createReceipt?.()?.outcome !== "created" || !lateBox.delete) {
              attachCleanupHandle(error, lateBox);
              return;
            }
            try {
              await lateBox.delete();
            } catch (cleanupError) {
              attachCleanupHandle(error, lateBox, cleanupError);
            }
          })
          .catch((lateError) => attachCleanupHandle(error, undefined, lateError));
      }
      throw error;
    }
    try {
      input.signal?.throwIfAborted();
      if (options.requireNativeSessionCapture) requireNativeCaptureProof(box, true);
      // The environment this call returns must accept a turn, and composing it
      // reads a deployment document that a starting sandbox cannot answer.
      // Both facts wait here, once, so no caller repeats the wait.
      await awaitSandboxRunning(box, options.client, {
        timeoutMs: readyTimeoutMs,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      input.signal?.throwIfAborted();
      if (checkpointVerify !== undefined) {
        await verifyWorkspaceCheckpointDigests(box, checkpointVerify, {
          ...(createOptions.cwd === undefined ? {} : { cwd: createOptions.cwd }),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        input.signal?.throwIfAborted();
      }
      if (outputSchemaDigest !== retainedOutputSchemaDigest(box.metadata?.[AUTHORED_OUTPUT_METADATA_KEY])) {
        throw new Error("Tangle selected sandbox did not retain its outputSchema digest");
      }
      if (outputSchemaDigest !== undefined) {
        const backend = await awaitWithSignal(box.backend?.status(), input.signal);
        if (backend?.type !== createOptions.backend?.type ||
            backend?.type !== retainedOutputBackend(box.metadata)) {
          throw new Error("Tangle selected sandbox does not retain the selected native outputSchema backend");
        }
      }
      if (options.requireNativeSessionCapture) requireNativeCaptureProof(box, true);
      const captureCapabilities = captureHarness === undefined ? undefined
        : await awaitWithSignal(requireNativeCaptureCapability(box, captureHarness), input.signal);
      const requestedResources = requestedResourceProfile(input.resources);
      const environment = await sandboxInstanceAsEnvironment(
        box,
        providerName,
        options.client,
        declaredCapabilities,
        input.signal ? { signal: input.signal } : undefined,
        {
          ...(input.retain === undefined ? {} : { retain: input.retain }),
          ...(options.readTurnAttachment === undefined ? {} : { readTurnAttachment: options.readTurnAttachment }),
          ...(requestedResources === undefined
            ? {}
            : { resources: requestedResources }),
          credentialSource,
          ...(freeModel === undefined ? {} : { freeModel }),
          ...(options.ephemeral ? { ephemeral: true } : {}),
          ...(createOptions.backend?.type === undefined ? {} : { backendType: createOptions.backend.type }),
          ...(outputSchemaDigest === undefined ? {} : { outputSchema: requestedOutputSchema, outputSchemaDigest }),
          ...(selectedProxySecrets === undefined ? {} : { proxySecrets: selectedProxySecrets }),
          ...(resolveModelCredentials === undefined ? {} : { resolveModelCredentials }),
          ...(createOptions.backend?.model?.cliAuth === undefined ? {} : {
            nativeAuth: { harness: createOptions.backend.type!, cliAuth: createOptions.backend.model.cliAuth },
          }),
          ...(createOptions.backend?.model?.cliAuth === undefined ? {} : { requireCliAuthReferences: true }),
          ...(options.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
          ...(captureCapabilities === undefined ? {} : { captureCapabilities }),
          ...(captureHarness === undefined ? {} : { captureHarness }),
          ...confidentialVerifierOption(options.confidentialAttestationVerifier),
        },
      );
      input.signal?.throwIfAborted();
      if (environment.modelSendBudgetDigest !== (requestedBudget === undefined ? undefined : canonicalCandidateDigest(requestedBudget))) {
        throw new Error("The selected sandbox did not retain the requested model send authorization");
      }
      if (requestedOutputSchema !== undefined && environment.capabilities?.structuredOutput?.jsonSchema !== true) {
        throw new Error("Tangle selected sandbox does not prove retained native JSON-schema support");
      }
      return environment;
    } catch (error) {
      if (box.createReceipt?.()?.outcome !== "created") {
        attachCleanupHandle(error, box);
        throw error;
      }
      if (!box.delete) {
        const baseError = error instanceof Error ? error : new Error(String(error));
        throw Object.assign(baseError, { cleanupHandle: box });
      }
      try {
        await box.delete();
      } catch (cleanupError) {
        const combined = new AggregateError([error, cleanupError], "Tangle environment validation and cleanup both failed");
        attachCleanupHandle(combined, box, cleanupError);
        throw combined;
      }
      throw error;
    }
  };
  const workspaceBranching = !options.ephemeral && options.client.get
    ? {
        async forEnvironment(
          sourceEnvironmentId: string,
          operation?: { signal?: AbortSignal },
        ) {
          assertProviderOperationOptions(
            operation,
            "Tangle workspaceBranching.forEnvironment",
          );
          const environmentId = boundedIdentifier(
            sourceEnvironmentId,
            "Tangle workspace branching source environment id",
          );
          operation?.signal?.throwIfAborted();
          const box = await awaitWithSignal(
            options.client.get?.(environmentId, operation),
            operation?.signal,
          );
          operation?.signal?.throwIfAborted();
          if (!box || box.id !== environmentId) return null;
          boundedIdentifier(box.id, "Tangle workspace branching environment id");
          if (options.requireNativeSessionCapture) requireNativeCaptureProof(box);
          return (
            createTangleWorkspaceBranching({
              box,
              client: options.client,
              provider: providerName,
              ...(options.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
              ...confidentialVerifierOption(
                options.confidentialAttestationVerifier,
              ),
            }) ?? null
          );
        },
      }
    : undefined;
  return {
    name: providerName,
    ...(exactProcess ? { exactProcess } : {}),
    ...(typeof options.client.secrets?.update !== "function" ? {} : { secrets: options.client.secrets }),
    ...(workspaceBranching === undefined ? {} : { workspaceBranching }),
    capabilities: resolveCapabilities,
    validateProfile: tangleProfileValidator(options.validateProfile, resolveModelCredentials),
    async create(input) {
      const { signal, ...material } = input;
      signal?.throwIfAborted();
      assertCreateInputShape(input);
      assertNoInlineSecretValues(input);
      for (const [field, value] of Object.entries(material)) {
        if (value === undefined) continue;
        // Only `profile` carries payload. Every other create field is control-plane text, and a
        // profile-shaped value smuggled through one of them stays on MAX_STRING_LENGTH.
        assertBoundedJson(value, `Tangle create ${field}`, field === "profile" ? PROFILE_AT_ROOT : undefined);
      }
      const acceptedInput = Object.freeze({
        ...deepFreeze(structuredClone(material)),
        ...(signal === undefined ? {} : { signal }),
      });
      return createAgentEnvironmentWithIdempotency(
        createRecords,
        acceptedInput,
        createEnvironment,
      );
    },
    ...(options.client.get
      ? {
          async get(id: string, operation?: AgentEnvironmentGetOptions): Promise<AgentEnvironment | null> {
            if (operation?.contextTransfer !== undefined) {
              throw new Error("Tangle context transfer attachment is not qualified by this receiver deployment");
            }
            if (operation !== undefined) AgentEnvironmentGetOptionsSchema.parse(operation);
            const reconnectBindings = operation?.proxySecrets === undefined ? undefined : captureProxySecrets(operation.proxySecrets);
            if (reconnectBindings === undefined && (operation?.expectedProxySecretGeneration !== undefined || operation?.requireInPlace !== undefined)) {
              throw new Error("Tangle proxy-secret reconnect controls require an explicit declaration");
            }
            if (reconnectBindings !== undefined) throw new Error("Tangle host bindings are selected at create; reconnect cannot replace them");
            boundedIdentifier(id, "Tangle environment id");
            await resolveCapabilities();
            operation?.signal?.throwIfAborted();
            const box = await awaitWithSignal(servedSandbox(options.client, id, operation?.signal, operation?.retry), operation?.signal);
            operation?.signal?.throwIfAborted();
            if (!box || boundedIdentifier(box.id, "Tangle environment id") !== id) return null;
            const outputSchemaDigest = retainedOutputSchemaDigest(box.metadata?.[AUTHORED_OUTPUT_METADATA_KEY]);
            // The new live container must prove capture, output support and any retained budget.
            if (options.requireNativeSessionCapture || outputSchemaDigest !== undefined ||
                box.metadata?.[MODEL_SEND_BUDGET_METADATA_KEY] !== undefined) {
              await resumeForReconnect(box, options.client, readyTimeoutMs, operation?.signal);
              if (options.requireNativeSessionCapture) requireNativeCaptureProof(box);
            }
            let backendType: string | undefined;
            let backendReadError: unknown;
            if (box.status === "running" && box.backend) {
              try {
                const status = await awaitWithSignal(box.backend.status(), operation?.signal);
                backendType = boundedIdentifier(status.type, "Tangle current backend");
              } catch (error) {
                operation?.signal?.throwIfAborted();
                backendReadError = error;
              }
            }
            let captureCapabilities;
            if (outputSchemaDigest !== undefined && backendType !== retainedOutputBackend(box.metadata)) {
              throw new Error(
                "Tangle cannot reconnect the retained outputSchema without its native outputSchema backend",
                backendReadError === undefined ? undefined : { cause: backendReadError },
              );
            }
            if (options.requireNativeSessionCapture) {
              if (backendType === undefined) {
                // The read's own failure (a 429 or 503 while the platform suspends the box)
                // stays the cause, so a caller classifies it as the transport fault it is.
                throw new Error(
                  "Tangle native capture requires the current selected backend before reconnect",
                  backendReadError === undefined ? undefined : { cause: backendReadError },
                );
              }
              captureCapabilities = await awaitWithSignal(requireNativeCaptureCapability(box, backendType), operation?.signal);
            }
            const declaredCapabilities = await resolveDeclaredCapabilities(backendType, outputSchemaDigest !== undefined);
            const environment = await sandboxInstanceAsEnvironment(
              box,
              providerName,
              options.client,
              declaredCapabilities,
              operation?.signal ? { signal: operation.signal } : undefined,
              {
                ...confidentialVerifierOption(options.confidentialAttestationVerifier),
                ...(options.readTurnAttachment === undefined ? {} : { readTurnAttachment: options.readTurnAttachment }),
                ...(options.ephemeral ? { ephemeral: true } : {}),
                ...(backendType === undefined ? {} : { backendType }),
                ...(outputSchemaDigest === undefined ? {} : { outputSchemaDigest }),
                ...(reconnectBindings === undefined ? {} : { proxySecrets: reconnectBindings }),
                ...(resolveModelCredentials === undefined ? {} : { resolveModelCredentials }),
                ...(options.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
                ...(captureCapabilities === undefined ? {} : { captureCapabilities }),
                ...(backendType === undefined ? {} : { captureHarness: backendType, credentialHarness: backendType }),
              },
            );
            if (outputSchemaDigest !== undefined && environment.capabilities?.structuredOutput?.jsonSchema !== true) {
              throw new Error("Tangle reconnected sandbox does not prove retained native JSON-schema support");
            }
            return environment;
          },
        }
      : {}),
    ...(options.client.list
      ? {
          async list(query?: AgentEnvironmentQuery, operation?: { signal?: AbortSignal }): Promise<AgentEnvironmentSummary[]> {
            assertProviderOperationOptions(operation, "Tangle list");
            assertEnvironmentQuery(query);
            operation?.signal?.throwIfAborted();
            if (query?.name !== undefined) boundedString(query.name, "Tangle environment query name");
            if (query?.providerOptions && Object.keys(query.providerOptions).length > 0) {
              throw new Error("Tangle environment list providerOptions are not supported");
            }
            if (query?.providerOptions !== undefined) {
              if (!query.providerOptions || typeof query.providerOptions !== "object" || Array.isArray(query.providerOptions)) {
                throw new Error("Tangle environment list providerOptions must be a JSON object");
              }
              assertBoundedJson(query.providerOptions, "Tangle environment list providerOptions");
            }
            if (query?.metadata !== undefined) {
              if (!query.metadata || typeof query.metadata !== "object" || Array.isArray(query.metadata)) {
                throw new Error("Tangle environment query metadata must be a JSON object");
              }
              assertBoundedJson(query.metadata, "Tangle environment query metadata");
            }
            const boxes: SandboxInstanceLike[] = [];
            for (let offset = 0; ; offset += SANDBOX_LIST_PAGE_SIZE) {
              if (offset > MAX_LIST_RESULTS) {
                throw new Error("Tangle environment list exceeded its page bound");
              }
              operation?.signal?.throwIfAborted();
              const page = await awaitWithSignal(
                options.client.list?.({
                  limit: SANDBOX_LIST_PAGE_SIZE,
                  offset,
                  ...(operation?.signal ? { signal: operation.signal } : {}),
                }),
                operation?.signal,
              );
              if (!Array.isArray(page) || page.length > SANDBOX_LIST_PAGE_SIZE) {
                throw new Error("Tangle environment list returned an invalid page size");
              }
              if (boxes.length + page.length > MAX_LIST_RESULTS) {
                throw new Error("Tangle environment list exceeded its result bound");
              }
              boxes.push(...page);
              if (page.length < SANDBOX_LIST_PAGE_SIZE) break;
            }
            const summaries = (boxes ?? []).filter((box) => {
              boundedIdentifier(box.id, "Tangle environment id");
              if (box.name !== undefined) boundedString(box.name, "Tangle environment name");
              if (box.metadata !== undefined) {
                if (!box.metadata || typeof box.metadata !== "object" || Array.isArray(box.metadata)) {
                  throw new Error("Tangle environment metadata must be a JSON object");
                }
                assertBoundedJson(box.metadata, "Tangle environment metadata");
              }
              const nameMatches = query?.name === undefined || box.name === query.name;
              const metadataMatches = query?.metadata === undefined ||
                Object.entries(query.metadata).every(([key, value]) => Object.hasOwn(box.metadata ?? {}, key) && JSON.stringify(box.metadata?.[key]) === JSON.stringify(value));
              return nameMatches && metadataMatches;
            }).map((box) => ({
              id: boundedIdentifier(box.id, "Tangle environment id"),
              provider: providerName,
              ...(box.name ? { name: box.name } : {}),
              status: statusFromUnknown(box.status),
              ...(box.metadata ? { metadata: box.metadata } : {}),
            }));
            operation?.signal?.throwIfAborted();
            return summaries;
          },
        }
      : {}),
  };
}

/**
 * Wait for a usable sandbox before a reconnect reads its container.
 *
 * The platform suspends a sandbox after its idle timeout (30 minutes by
 * default) and nothing resumes it on access. A root turn stalled on an
 * upstream 429 for that long comes back to a stopped box; without a resume,
 * every later reconnect finds no live backend and refuses identically until
 * the driver exhausts its attempts. After the resume the sidecar reports the
 * interrupted execution as a terminal failure, so the caller settles that
 * execution and replaces it once instead of dispatching beside it.
 * A box can also report running while its replacement filesystem incarnation
 * is still becoming ready. The same SDK wait closes that gap before backend
 * status is read.
 */
async function resumeForReconnect(
  box: SandboxInstanceLike,
  client: TangleProviderOptions["client"],
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  // A running lifecycle status can precede the filesystem incarnation and
  // selected backend becoming readable after a container restart. The SDK's
  // waitFor("running") also waits for that incarnation to be ready.
  if (box.status === "stopped") {
    if (!box.resume) {
      throw new Error(`Tangle sandbox ${box.id} is stopped and the linked client cannot resume it`);
    }
    try {
      await awaitWithSignal(box.resume({ timeoutMs, ...(signal ? { signal } : {}) }), signal);
    } catch (error) {
      signal?.throwIfAborted();
      // Another reconnect may have resumed the same box first; its state decides.
      await box.refresh?.(signal).catch(() => undefined);
      const after = statusFromUnknown(box.status);
      if (after !== "running" && after !== "pending" && after !== "provisioning") throw error;
    }
  }
  await awaitSandboxRunning(box, client, { timeoutMs, ...(signal ? { signal } : {}) });
}

async function resolveBackend(
  client: TangleProviderOptions["client"],
  backendType: string | undefined,
) {
  if (backendType === undefined) return undefined;
  // A failed read is not evidence that the selected backend lacks support.
  // Preserve the transport or validation error before any create effect.
  if (client.getBackend) return await client.getBackend(backendType);
  if (!client.listBackends) return undefined;
  const catalog = await client.listBackends();
  return catalog.backends.find((backend) => backend.type === backendType);
}

function assertProviderOperationOptions(
  options: { signal?: AbortSignal } | undefined,
  label: string,
): void {
  if (options === undefined) return;
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error(`${label} options must be an object`);
  }
  for (const key of Object.keys(options)) {
    if (key !== "signal") throw new Error(`${label} options contain unsupported fields`);
  }
}

function assertEnvironmentQuery(query: AgentEnvironmentQuery | undefined): void {
  if (query === undefined) return;
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    throw new Error("Tangle environment query must be an object");
  }
  const keys = new Set(Object.keys(query));
  for (const key of ["name", "metadata", "providerOptions"]) keys.delete(key);
  if (keys.size > 0) throw new Error("Tangle environment query contains unsupported fields");
}
