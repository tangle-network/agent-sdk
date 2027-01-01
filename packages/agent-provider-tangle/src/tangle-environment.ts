import type { PromptOptions } from "@tangle-network/sandbox";
import { assertCliAuthReferenceSupported, type CliAuthReference } from "@tangle-network/sandbox/auth";
import { canonicalCandidateDigest, type AgentOutputSchema } from "@tangle-network/agent-interface";
import { captureProxySecrets, mergeProxySecrets, PROXY_SECRETS_METADATA_KEY } from "./tangle-proxy-secrets.js";
import {
  captureModelCredentials,
  MODEL_SEND_BUDGET_METADATA_KEY,
  NATIVE_RESUME_CHECKPOINT_METADATA_KEY,
  sandboxOutputSchema,
  validateModelSendBudgetRequest,
} from "./tangle-create-options.js";
import { AgentTurnInputSchema, deepFreeze } from "@tangle-network/agent-interface";
import { AgentEnvironmentCapabilitiesSchema } from "@tangle-network/agent-interface/environment-provider";
import type {
  AgentExactRunControlRef,
  AgentRunControlRef,
  InteractionAcknowledgement,
  InteractionResponseCommand,
} from "@tangle-network/agent-interface";
import type {
  AgentEnvironment,
  AgentEnvironmentCapabilities,
  AgentEnvironmentObservation,
  AgentEnvironmentStatus,
  AgentInteractiveSession,
  AgentInteractiveSessionRef,
  AgentModelSendBudgetReceipt,
  AgentSession,
  AgentTerminalSession,
  AgentTurnInput,
  ExecRequest,
  ExecResult,
  PlacementInfo,
  ResourceProfile,
  ProxySecretBinding,
} from "@tangle-network/agent-interface/environment-provider";
import type {
  SandboxClientLike,
  SandboxInstanceLike,
  SandboxRuntimeCapabilityDocument,
  TangleModelCredentialResolver,
} from "./tangle-types.js";
import { environmentEventFromSandboxEvent, exactReplayRefusalCheck } from "./tangle-events.js";
import {
  executionIdFromTurnInput,
  promptFromTurnInput,
  promptOptionsFromTurnInput,
  preparePromptOptions, proxySecretReceiptFromSandbox,
} from "./tangle-prompt.js";
import {
  creationFromSandboxCreateReceipt,
  placementInfoFromLoopPlacement,
  statusFromUnknown,
} from "./tangle-environment-values.js";
import { execResultFromSandboxExecResult } from "./tangle-result-values.js";
import {
  capabilitiesForSandbox,
  frozenCapabilityDocument,
  sandboxCapabilitySupport,
} from "./tangle-capabilities.js";
import { nativeFreeModel, profileCredentialSource, TANGLE_NATIVE_FREE_MODEL, type ProfileCredentialSource } from "./model-credential-source.js";
import { deploymentCapabilitySupport, readDeploymentCapabilitySupport, type DeploymentCapabilitySupport } from "./tangle-deployment-capabilities.js";
import {
  awaitWithSignal,
  assertBoundedJson,
  boundedIdentifier,
  boundedString,
  MAX_PAYLOAD_STRING_BYTES,
} from "./tangle-contract-safety.js";
import {
  assertExecOptions,
  assertOptionKeys,
} from "./tangle-environment-validation.js";
import {
  environmentDestruction,
  environmentSleep,
  interruptExecutionAfterAbort,
} from "./tangle-environment-control.js";
import { dispatchEnvironmentRun } from "./tangle-environment-dispatch.js";
import { sandboxSessionAsAgentSession } from "./tangle-environment-session.js";
import { tangleInteractionResponder } from "./tangle-interaction-response.js";
import { DEFAULT_TANGLE_READY_TIMEOUT_MS, failedAsleep } from "./tangle-readiness.js";
import { createExecutionUsageLog } from "./tangle-usage-log.js";
import { createStepUsageFold } from "./tangle-step-usage.js";
import { observeTangleEnvironment } from "./tangle-observation.js";
import { createTangleTerminalRegistry } from "./tangle-terminal.js";
import { createTangleInteractiveAgentRegistry } from "./tangle-interactive.js";
import {
  confidentialVerifierOption,
  createTangleWorkspaceBranching,
} from "./tangle-workspace-branching.js";
import type { TangleConfidentialAttestationVerifier } from "./tangle-types.js";
import { bindTangleEvidenceEnvironment, clearTangleControlRef, noteTangleSession } from "./tangle-session-control.js";
import { retainTangleFileOutput } from "./tangle-retained-file.js";
import { assertNativeCaptureHarness } from "./tangle-native-capture-proof.js";

const UNPROVEN_CLI_AUTH = "Tangle selected sandbox does not prove native credential reference support";

/** Compose measured sandbox operations; metadata records intent, never grant authority. */
export async function sandboxInstanceAsEnvironment(
  box: SandboxInstanceLike,
  providerName: string,
  client: SandboxClientLike,
  declaredCapabilities: AgentEnvironmentCapabilities,
  operation?: { signal?: AbortSignal },
  request?: {
    resources?: ResourceProfile;
    retain?: { paths: readonly string[] };
    proxySecrets?: ProxySecretBinding[];
    confidentialAttestationVerifier?: TangleConfidentialAttestationVerifier;
    requireNativeSessionCapture?: boolean;
    ephemeral?: boolean;
    readyTimeoutMs?: number;
    requireCliAuthReferences?: boolean;
    credentialSource?: ProfileCredentialSource;
    freeModel?: string;
    credentialHarness?: string;
    nativeAuth?: { harness: string; cliAuth: CliAuthReference };
    resolveModelCredentials?: TangleModelCredentialResolver;
    captureCapabilities?: SandboxRuntimeCapabilityDocument;
    captureHarness?: string;
    outputSchema?: AgentOutputSchema;
    outputSchemaDigest?: string;
  },
  existing?: { handle: AgentEnvironment; fields: string[] },
): Promise<AgentEnvironment> {
  const environmentId = boundedIdentifier(box.id, "Tangle environment id");
  boundedIdentifier(providerName, "Tangle provider name");
  if (box.metadata !== undefined) {
    if (!box.metadata || typeof box.metadata !== "object" || Array.isArray(box.metadata)) {
      throw new Error("Tangle environment metadata must be a JSON object");
    }
    assertBoundedJson(box.metadata, "Tangle environment metadata");
  }
  const asleep = box.status === "stopped" || failedAsleep(box);
  const budget = failedAsleep(box) ? {} : await environmentModelSendBudget(box, operation?.signal);
  const support = sandboxCapabilitySupport(box, client, request?.resources);
  const deployment = request?.captureCapabilities === undefined
    ? await readDeploymentCapabilitySupport(box, existing ? { ...operation, retryReadOnWake: true } : operation)
    : deploymentCapabilitySupport(request.captureCapabilities);
  const recordedProxySecrets = box.metadata?.[PROXY_SECRETS_METADATA_KEY];
  const persistedProxySecrets = recordedProxySecrets === undefined ? undefined : captureProxySecrets(recordedProxySecrets);
  if (request?.proxySecrets !== undefined && persistedProxySecrets !== undefined &&
      canonicalCandidateDigest(request.proxySecrets) !== canonicalCandidateDigest(persistedProxySecrets)) {
    throw new Error("Tangle recorded host bindings differ from the requested selection");
  }
  const recordedCredentials = box.metadata?.modelCredentials;
  const recordedNativeReference = recordedCredentials !== null && typeof recordedCredentials === "object" &&
    Object.hasOwn(recordedCredentials, "cliAuth");
  // A sleeping sandbox cannot answer, and it has to be read to be woken. No turn starts through such a read.
  if (!deployment.cliAuthReferences &&
      (request?.requireCliAuthReferences || (recordedNativeReference && !asleep))) {
    throw new Error(UNPROVEN_CLI_AUTH);
  }
  const persistedNative = recordedNativeReference
    ? captureModelCredentials(recordedCredentials as { cliAuth: CliAuthReference })
    : undefined;
  const proxySecrets = mergeProxySecrets(request?.proxySecrets ?? persistedProxySecrets,
    persistedNative !== undefined && "cliAuth" in persistedNative ? persistedNative.proxySecrets : undefined);
  const persistedReference = persistedNative !== undefined && "cliAuth" in persistedNative
    ? persistedNative.cliAuth : undefined;
  if (request?.nativeAuth !== undefined && persistedReference !== undefined &&
    canonicalCandidateDigest(request.nativeAuth.cliAuth) !== canonicalCandidateDigest(persistedReference)) {
    throw new Error("Tangle persisted native credential differs from its selected creation reference");
  }
  const nativeReference = request?.nativeAuth?.cliAuth ?? persistedReference;
  const credentialHarness = request?.nativeAuth?.harness ?? request?.credentialHarness;
  const freeModel = box.metadata?.[TANGLE_NATIVE_FREE_MODEL];
  const boundCredentialSource = request?.credentialSource ??
    (typeof freeModel === "string" ? "free" : recordedCredentials !== undefined ? "subscription" : "router");
  if (boundCredentialSource === "free" && (typeof freeModel !== "string" ||
      (request?.freeModel !== undefined && request.freeModel !== freeModel) || recordedCredentials !== undefined)) {
    throw new Error("Tangle Sandbox did not retain the exact keyless model binding");
  }
  const creation = creationFromSandboxCreateReceipt(box.createReceipt?.());
  const sourceCreatedAt = box.createdAt instanceof Date ? box.createdAt.toISOString() : box.createdAt;
  const measuredCapabilities = capabilitiesForSandbox(
    declaredCapabilities, support, deployment,
    confidentialVerifierOption(request?.confidentialAttestationVerifier),
  );
  measuredCapabilities.workspace.retainFileOutput =
    measuredCapabilities.workspace.retainFileOutput === true && typeof box.stop === "function" &&
    creation !== undefined && typeof sourceCreatedAt === "string" && Number.isFinite(Date.parse(sourceCreatedAt)) &&
    request?.ephemeral !== true && measuredCapabilities.retainedControl !== undefined;
  const capabilities = frozenCapabilityDocument(
    AgentEnvironmentCapabilitiesSchema.parse(
      measuredCapabilities,
    ),
  );
  const workspaceBranching =
    capabilities.branching.checkpoint &&
    capabilities.branching.fork &&
    capabilities.branching.lookup === true &&
    capabilities.branching.cleanup === true
      ? createTangleWorkspaceBranching({
          box,
          client,
          provider: providerName,
          ...confidentialVerifierOption(request?.confidentialAttestationVerifier),
          ...(request?.requireNativeSessionCapture ? { requireNativeSessionCapture: true } : {}),
        })
      : undefined;
  // Session operations follow the measured environment document.
  const retainedControl = capabilities.retainedControl !== undefined;
  const interactionResponses = capabilities.interactions !== undefined;
  // Observations report the newest usage measured through this handle.
  const usageLog = createExecutionUsageLog();
  const prepareTurn = environmentTurnPreparation(box, providerName, environmentId, request,
    deployment, nativeReference, credentialHarness, boundCredentialSource, proxySecrets,
    typeof freeModel === "string" ? freeModel : undefined);
  const prepareOptions = (options: PromptOptions) => {
    const backend = options.backend;
    const expectedOutput = request?.outputSchemaDigest;
    if (expectedOutput !== undefined) {
      const profile = backend?.profile;
      const supplied = sandboxOutputSchema(profile);
      if (
        (backend?.type !== undefined && backend.type !== "claude-code") ||
        (profile?.harness !== undefined && profile.harness !== "claude-code") ||
        (supplied !== undefined && canonicalCandidateDigest(supplied) !== expectedOutput)
      ) {
        throw new Error("Tangle turn must preserve its retained outputSchema and Claude Code backend");
      }
      // Runtime lowers the schema into create options. Its subscription turns
      // repeat the selected profile without that field, replacing SDK defaults.
      if (supplied === undefined) {
        const outputSchema = request?.outputSchema;
        if (outputSchema === undefined) {
          throw new Error("A fresh turn on a reconnected Tangle sandbox requires its exact outputSchema");
        }
        if (profile !== undefined) {
          const projected = { ...profile, outputSchema };
          options = { ...options, backend: { ...backend, profile: projected } };
        }
      }
    }
    return preparePromptOptions(box, options, providerName,
      request?.proxySecrets ?? options.backend?.profile?.proxySecrets, deployment.previousRun);
  };
  const dispatchRun =
    capabilities.streaming.detach && box.dispatchPrompt
      ? dispatchEnvironmentRun(box, providerName, environmentId, prepareOptions)
      : undefined;
  const dispatch = dispatchRun === undefined ? undefined : async (input: AgentTurnInput) => {
    return dispatchRun(await prepareTurn(input));
  };
  const exactExecutionEvents = (options: {
    sessionId: string;
    executionId: string;
    since?: string;
    signal?: AbortSignal;
    controlRef?: AgentExactRunControlRef;
  }) =>
    box.streamPrompt("", {
      sessionId: options.sessionId,
      executionId: options.executionId,
      // Exact replay starts at the first event when no cursor was supplied.
      lastEventId: options.since ?? "0",
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.controlRef ? { runControlRef: options.controlRef } : {}),
    });
  const operations: AgentEnvironment = {
    id: environmentId,
    provider: providerName,
    get proxySecretReceipt() { return proxySecretReceiptFromSandbox(box); },
    ...(creation === undefined ? {} : { creation }),
    ...budget,
    ...(box.name ? { name: boundedString(box.name, "Tangle environment name") } : {}),
    ...(box.metadata ? { metadata: snapshotMetadata(box.metadata) } : {}),
    capabilities,
    ...(capabilities.workspace.retainFileOutput === true && typeof sourceCreatedAt === "string" ? {
      retainFileOutput: (input, operation) => retainTangleFileOutput(
        environment, box, sourceCreatedAt, request?.retain?.paths ?? [], input, operation,
      ),
    } : {}),
    ...(workspaceBranching === undefined
      ? {}
      : { workspaceBranching }),
    async status(options?: { signal?: AbortSignal }): Promise<AgentEnvironmentStatus> {
      assertOptionKeys(options, ["signal"], "Tangle environment status");
      await awaitWithSignal(box.refresh?.(options?.signal), options?.signal);
      return statusFromUnknown(box.status);
    },
    stream: environmentTurnStream(box, providerName, environmentId, prepareTurn, prepareOptions,
      (sessionId, executionId) => noteTangleSession(environment, sessionId, executionId), usageLog),
    ...(dispatch ? { async dispatch(input: AgentTurnInput) {
      clearTangleControlRef(environment);
      const ref = await dispatch(input);
      noteTangleSession(environment, ref.id, input.executionId ?? input.controlRef?.executionId ?? ref.controlRef?.executionId, ref.controlRef ?? null);
      return ref;
    } } : {}),
    ...((capabilities.sessions.continue || capabilities.streaming.replay || capabilities.streaming.detach) &&
    box.session
      ? {
          session(id: string, options?: { controlRef?: AgentRunControlRef; signal?: AbortSignal }): AgentSession {
            boundedIdentifier(id, "Tangle session id");
            assertOptionKeys(options, ["controlRef", "signal"], "Tangle session");
            options?.signal?.throwIfAborted();
            const session = box.session?.(
              id,
              options?.signal ? { signal: options.signal } : undefined,
            );
            if (!session) throw new Error("sandbox session(id) returned undefined");
            options?.signal?.throwIfAborted();
            boundedIdentifier(session.id, "Tangle session id");
            if (session.id !== id) {
              throw new Error("sandbox session(id) returned an unrelated session");
            }
            const agentSession = sandboxSessionAsAgentSession(
              session,
              options?.controlRef,
              providerName,
              environmentId,
              dispatchRun,
              exactExecutionEvents,
              retainedControl,
              interactionResponses,
              usageLog,
              capabilities.nativeContinuation !== undefined,
              prepareTurn,
              (executionId) => noteTangleSession(environment, id, executionId),
              prepareOptions,
              request?.outputSchemaDigest,
            );
            // Every concrete retained session must honor the advertised cancellation.
            if (
              capabilities.sessions.continue &&
              typeof agentSession.cancelRun !== "function"
            ) {
              throw new Error(
                "Tangle retained session support requires SandboxSession.cancelRun",
              );
            }
            return agentSession;
          },
        }
      : {}),
    ...(interactionResponses && box.session
      ? {
          respondToInteraction(
            command: InteractionResponseCommand,
            options?: { signal?: AbortSignal },
          ): Promise<InteractionAcknowledgement> {
            assertOptionKeys(options, ["signal"], "Tangle interaction response");
            options?.signal?.throwIfAborted();
            // Bind the command to an actual session of this environment.
            const sessionId = boundedIdentifier(
              command?.binding?.sessionId,
              "Tangle interaction session id",
            );
            const session = box.session?.(
              sessionId,
              options?.signal ? { signal: options.signal } : undefined,
            );
            if (!session) throw new Error("sandbox session(id) returned undefined");
            if (session.id !== sessionId) {
              throw new Error("sandbox session(id) returned an unrelated session");
            }
            return tangleInteractionResponder({
              session,
              sessionId,
              environmentId,
            })(command, options);
          },
        }
      : {}),
    ...environmentWorkspaceOperations(box, client, capabilities),
    ...(capabilities.observation
      ? {
          async observe(options?: {
            signal?: AbortSignal;
          }): Promise<AgentEnvironmentObservation> {
            assertOptionKeys(options, ["signal"], "Tangle observe");
            return await observeTangleEnvironment(
              {
                box,
                client,
                provider: providerName,
                environmentId,
                ...(request?.resources === undefined
                  ? {}
                  : { requestedResources: request.resources }),
                usageLog,
              },
              options,
            );
          },
        }
      : {}),
    ...environmentInteractiveOperations(box, capabilities, providerName, environmentId),
    async refresh(options?: { signal?: AbortSignal }): Promise<void> {
      assertOptionKeys(options, ["signal"], "Tangle refresh");
      options?.signal?.throwIfAborted();
      await awaitWithSignal(box.refresh?.(options?.signal), options?.signal);
      options?.signal?.throwIfAborted();
    },
    ...(request?.ephemeral === true ? {}
      : environmentSleep(box, client, request?.readyTimeoutMs ?? DEFAULT_TANGLE_READY_TIMEOUT_MS)),
    ...(support.destroy ? { destroy: environmentDestruction(box, request?.ephemeral === true) } : {}),
  };
  const environment = existing?.handle ?? operations;
  if (existing) {
    // Keep the handle (and its evidence bindings) that the caller already owns.
    for (const key of existing.fields) {
      if (!Object.hasOwn(operations, key)) Reflect.deleteProperty(environment, key);
    }
    Object.defineProperties(environment, Object.getOwnPropertyDescriptors(operations));
  } else {
    bindTangleEvidenceEnvironment(environment, box);
  }
  return environment;
}

/** Metadata names the request. Only the live ledger can prove its continuation. */
async function environmentModelSendBudget(
  box: SandboxInstanceLike,
  signal?: AbortSignal,
): Promise<Pick<AgentEnvironment, "modelSendBudgetDigest" | "modelSendBudget">> {
  const recorded = box.metadata?.[MODEL_SEND_BUDGET_METADATA_KEY];
  if (recorded === undefined) return {};
  const ledger = box.modelSendBudget;
  const validate = validateModelSendBudgetRequest;
  if (!validate || !ledger?.get) {
    throw new Error("This sandbox cannot prove its retained model send authorization");
  }
  // The SDK validates the request binding and reconciles token receipts.
  // Older Sandbox type declarations only know monetary ledgers.
  const verify = (terms: unknown, receipt: unknown) => ({
    request: validate(terms, { receipt }),
    issued: receipt as AgentModelSendBudgetReceipt,
  });
  signal?.throwIfAborted();
  const { request, issued: first } = verify(recorded, await awaitWithSignal(ledger.get(), signal));
  const modelSendBudgetDigest = canonicalCandidateDigest(request);
  const close = ledger.close?.bind(ledger);
  if (!close) return { modelSendBudgetDigest };

  // The issuer selects two terms outside the original request.
  const { routeHash, maxPerSend } = first.tokens ?? {};
  const checked = (receipt: unknown) => {
    const { issued } = verify(request, receipt);
    if (issued.tokens?.routeHash !== routeHash || issued.tokens?.maxPerSend !== maxPerSend) {
      throw new Error("The model send budget issuer terms changed after attachment");
    }
    return deepFreeze(issued);
  };
  return {
    modelSendBudgetDigest,
    modelSendBudget: {
      async get(options) {
        assertOptionKeys(options, ["signal"], "Tangle model send budget get");
        options?.signal?.throwIfAborted();
        return checked(await awaitWithSignal(ledger.get(), options?.signal));
      },
      async close(options) {
        assertOptionKeys(options, ["waitMs", "signal"], "Tangle model send budget close");
        options?.signal?.throwIfAborted();
        const wait = options?.waitMs === undefined ? undefined : { waitMs: options.waitMs };
        return checked(await awaitWithSignal(close(wait), options?.signal));
      },
    },
  };
}

function snapshotMetadata(
  metadata: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  return deepFreeze(structuredClone(metadata));
}

type EnvironmentRequest = NonNullable<Parameters<typeof sandboxInstanceAsEnvironment>[5]>;
function environmentTurnPreparation(
  box: SandboxInstanceLike, providerName: string, environmentId: string,
  request: EnvironmentRequest | undefined, deployment: DeploymentCapabilitySupport,
  nativeReference: CliAuthReference | undefined, credentialHarness: string | undefined,
  boundCredentialSource: ProfileCredentialSource, proxySecrets: ProxySecretBinding[] | undefined,
  freeModel: string | undefined,
): (input: AgentTurnInput) => Promise<AgentTurnInput> {
  const assertCaptureInput = (input: AgentTurnInput): void => {
    const backend = promptOptionsFromTurnInput(input, { provider: providerName, environmentId }).backend;
    if (input.nativeResume !== undefined) {
      const checkpointId = box.metadata?.[NATIVE_RESUME_CHECKPOINT_METADATA_KEY];
      const harness = backend?.type ?? backend?.profile?.harness;
      if (checkpointId !== input.nativeResume.sourceCheckpointId ||
          harness !== input.nativeResume.harness ||
          (backend?.profile?.harness !== undefined && backend.profile.harness !== harness) ||
          nativeReference === undefined || boundCredentialSource !== "subscription") {
        throw new Error("Tangle native resume requires the exact restored checkpoint, harness, and selected subscription credential");
      }
    }
    const turnSource = backend?.profile === undefined ? undefined : profileCredentialSource(backend.profile);
    if (turnSource !== undefined && turnSource !== boundCredentialSource) {
      throw new Error("Tangle turn credential source differs from its environment; create a separate environment for that profile");
    }
    if (backend?.model?.cliAuth !== undefined && boundCredentialSource !== "subscription") {
      throw new Error("Tangle router environment cannot inherit native subscription credentials");
    }
    if ((nativeReference ?? backend?.model?.cliAuth) !== undefined && !deployment.cliAuthReferences) {
      throw new Error(UNPROVEN_CLI_AUTH);
    }
    if (!request?.requireNativeSessionCapture) return;
    if (!request.captureCapabilities) throw new Error("Tangle native capture has no measured container capability document");
    const profileHarness = typeof backend?.profile === "object" ? backend.profile.harness : undefined;
    if (backend?.type !== undefined && profileHarness !== undefined && backend.type !== profileHarness) {
      throw new Error("Tangle native capture turn backend differs from its exact profile harness");
    }
    assertNativeCaptureHarness(request.captureCapabilities, backend?.type ?? profileHarness ?? request.captureHarness);
  };
  const prepareTurn = async (input: AgentTurnInput): Promise<AgentTurnInput> => {
    AgentTurnInputSchema.parse(input);
    input.signal?.throwIfAborted();
    assertCaptureInput(input);
    const requestedTurnProfile = input.profile ?? promptOptionsFromTurnInput(input, { provider: providerName, environmentId }).backend?.profile;
    if (requestedTurnProfile?.proxySecrets !== undefined &&
        canonicalCandidateDigest(mergeProxySecrets(proxySecrets, captureProxySecrets(requestedTurnProfile.proxySecrets))) !== canonicalCandidateDigest(proxySecrets ?? [])) {
      throw new Error("Tangle turn proxy-secret declarations differ from its environment");
    }
    const replay = input.lastEventId !== undefined || input.controlRef !== undefined;
    if (boundCredentialSource === "free" && freeModel !== undefined) {
      const backend = promptOptionsFromTurnInput(input, { provider: providerName, environmentId }).backend;
      if (replay && backend === undefined && input.model === undefined) return input;
      const model = backend?.model;
      if (!backend?.profile || nativeFreeModel(backend.profile) !== freeModel ||
          (backend.type !== undefined && backend.type !== "opencode") ||
          (input.model !== undefined && input.model.replace(/^opencode\//, "") !== freeModel) ||
          (model?.model !== undefined && model.model.replace(/^opencode\//, "") !== freeModel) ||
          (model?.provider !== undefined && model.provider !== "opencode") ||
          (model?.mode !== undefined && model.mode !== "cli") ||
          model?.apiKey || model?.apiKeyEnv || model?.cliAuth || model?.baseUrl ||
          model?.authMode || model?.authFiles?.length) {
        throw new Error("Tangle keyless turn cannot replace its exact native model or supply credentials");
      }
      return {
        ...input,
        ...(input.model === undefined ? {} : { model: freeModel }),
        providerOptions: {
          backend: {
            ...backend,
            type: "opencode",
            model: { mode: "cli", provider: "opencode", model: freeModel },
          },
        },
      };
    }
    // OpenCode coding-plan seats grant apiKeyEnv+baseUrl, not cliAuth. Resolve and
    // rewrite the turn before dispatch so the retained box receives the selected seat
    // (agent-container#23027 / #21867).
    if (nativeReference === undefined) {
      if (replay || request?.resolveModelCredentials === undefined) return input;
      const backend = promptOptionsFromTurnInput(input, { provider: providerName, environmentId }).backend;
      const harness = backend?.type ?? backend?.profile?.harness ?? credentialHarness;
      if (harness !== "opencode") return input;
      // Resolver is attached to every environment; only subscription OpenCode
      // turns need coding-plan seat rebind (create path is subscription-only).
      if (boundCredentialSource !== "subscription") return input;
      if (!deployment.opencodeCredentialContinuations) {
        throw new Error(
          "Tangle fresh OpenCode subscription turns require proven OpenCode credential continuation",
        );
      }
      if (credentialHarness !== undefined && harness !== credentialHarness) {
        throw new Error("Tangle native credential turn must preserve its selected environment harness");
      }
      const profile = backend?.profile;
      if (profile === undefined || profileCredentialSource(profile) !== "subscription") {
        throw new Error("Tangle subscription turn selection requires its exact inline profile");
      }
      const turnId = boundedIdentifier(input.turnId, "Tangle subscription turn id");
      const binding = {
        kind: "native-turn-credentials.v1",
        environmentId,
        sessionId: input.sessionId ?? null,
        turnId,
      };
      const selected = captureModelCredentials(await awaitWithSignal(
        Promise.resolve(request.resolveModelCredentials(Object.freeze({
          ...deepFreeze({
            profile,
            idempotencyKey: canonicalCandidateDigest(binding),
            metadata: { nativeCredentialTurn: binding },
          }),
          ...(input.signal ? { signal: input.signal } : {}),
        }))),
        input.signal,
      ));
      if (selected === undefined || !("apiKeyEnv" in selected) || !("baseUrl" in selected)) {
        throw new Error(
          "Tangle subscription turn resolver must select a stored OpenCode apiKeyEnv and baseUrl",
        );
      }
      const selectedProxySecrets = mergeProxySecrets(proxySecrets, selected.proxySecrets);
      if (selectedProxySecrets !== undefined) {
        if (canonicalCandidateDigest(selectedProxySecrets) !== canonicalCandidateDigest(proxySecrets)) {
          throw new Error("Tangle retained subscription turn cannot change its proxy-secret declarations");
        }
      }
      input.signal?.throwIfAborted();
      const { profile: _profile, ...backendOptions } = backend ?? {};
      return {
        ...input,
        providerOptions: {
          ...input.providerOptions,
          backend: {
            ...(input.profile === undefined ? backend : backendOptions),
            type: "opencode",
            model: {
              ...(backend?.model ?? {}),
              apiKeyEnv: selected.apiKeyEnv,
              baseUrl: selected.baseUrl,
            },
          },
        },
      };
    }
    const backend = promptOptionsFromTurnInput(input, { provider: providerName, environmentId }).backend;

    if (replay && backend === undefined) return input;
    const harness = backend?.type ?? backend?.profile?.harness ?? credentialHarness;
    if (credentialHarness === undefined || harness !== credentialHarness ||
      (backend?.profile?.harness !== undefined && backend.profile.harness !== harness)) {
      throw new Error("Tangle native credential turn must preserve its selected environment harness");
    }
    const model = backend?.model ?? {};
    if (model.cliAuth !== undefined &&
      canonicalCandidateDigest(model.cliAuth) !== canonicalCandidateDigest(nativeReference)) {
      throw new Error("Tangle native credential turn cannot replace its selected account reference");
    }
    assertCliAuthReferenceSupported(harness, { ...model, cliAuth: nativeReference });
    let selectedReference = nativeReference;
    // Fresh subscription turns need an owner-bound grant and proven HOME continuity.
    if (!replay && request?.resolveModelCredentials !== undefined &&
        (harness === "claude-code" || harness === "codex")) {
      const supported = harness === "claude-code"
        ? deployment.claudeTokenContinuations && nativeReference.format === "token"
        : deployment.codexCredentialContinuations &&
          (nativeReference.format === "bundle" || nativeReference.format === "files");
      if (!supported || box.grantNativeCredential === undefined) {
        throw new Error(harness === "claude-code"
          ? "Tangle fresh subscription turns require proven Claude token continuation and named-grant support"
          : "Tangle fresh subscription turns require proven Codex credential continuation and named-grant support");
      }
      const profile = backend?.profile;
      if (profile === undefined || profileCredentialSource(profile) !== "subscription") {
        throw new Error("Tangle subscription turn selection requires its exact inline profile");
      }
      const turnId = boundedIdentifier(input.turnId, "Tangle subscription turn id");
      const binding = {
        kind: "native-turn-credentials.v1",
        environmentId,
        sessionId: input.sessionId ?? null,
        turnId,
      };
      const selected = captureModelCredentials(await awaitWithSignal(
        Promise.resolve(request.resolveModelCredentials(Object.freeze({
          ...deepFreeze({
            profile,
            idempotencyKey: canonicalCandidateDigest(binding),
            metadata: { nativeCredentialTurn: binding },
          }),
          ...(input.signal ? { signal: input.signal } : {}),
        }))),
        input.signal,
      ));
      if (selected === undefined || !("cliAuth" in selected) ||
          (harness === "claude-code"
            ? selected.cliAuth.format !== "token"
            : selected.cliAuth.format !== "bundle" && selected.cliAuth.format !== "files")) {
        throw new Error(`Tangle subscription turn resolver must select a stored ${harness} native reference`);
      }
      const selectedProxySecrets = mergeProxySecrets(proxySecrets, selected.proxySecrets);
      if (selectedProxySecrets !== undefined) {
        if (canonicalCandidateDigest(selectedProxySecrets) !== canonicalCandidateDigest(proxySecrets)) {
          throw new Error("Tangle retained subscription turn cannot change its proxy-secret declarations");
        }
      }
      selectedReference = selected.cliAuth;
      assertCliAuthReferenceSupported(harness, { ...model, cliAuth: selectedReference });
      input.signal?.throwIfAborted();
      await awaitWithSignal(box.grantNativeCredential(
        { harness, cliAuth: selectedReference,
        },
        input.signal ? { signal: input.signal } : undefined,
      ), input.signal);
      input.signal?.throwIfAborted();

    }
    const selectedModel = { ...model, cliAuth: selectedReference };
    assertCliAuthReferenceSupported(harness, selectedModel);
    // Replay checks substitutions without rewriting admitted identity.
    if (replay) return input;
    const { profile: _profile, ...backendOptions } = backend ?? {};
    return {
      ...input,
      providerOptions: {
        ...input.providerOptions,
        // Projection retains the exact typed profile for dispatch.
        backend: { ...(input.profile === undefined ? backend : backendOptions), type: harness, model: { ...selectedModel, authMode: "oauth" } },
      },
    };
  };
  return prepareTurn;
}

function environmentWorkspaceOperations(
  box: SandboxInstanceLike, client: SandboxClientLike, capabilities: AgentEnvironmentCapabilities,
): Pick<AgentEnvironment, "read" | "write" | "exec" | "placement"> {
  return {
    ...(capabilities.workspace.read && box.read
      ? {
          async read(path: string, options?: { sessionId?: string; signal?: AbortSignal }): Promise<string> {
            boundedString(path, "Tangle path");
            assertOptionKeys(options, ["sessionId", "signal"], "Tangle read");
            if (options?.sessionId !== undefined) boundedIdentifier(options.sessionId, "Tangle read session id");
            options?.signal?.throwIfAborted();
            const content = await awaitWithSignal(box.read?.(path, options), options?.signal);
            options?.signal?.throwIfAborted();
            if (
              typeof content !== "string" ||
              Buffer.byteLength(content, "utf8") > MAX_PAYLOAD_STRING_BYTES
            ) {
              throw new Error("Tangle file content exceeds its bound");
            }
            return content;
          },
        }
      : {}),
    ...(capabilities.workspace.write && box.write
      ? {
          async write(path: string, content: string, options?: { sessionId?: string; signal?: AbortSignal }): Promise<void> {
            boundedString(path, "Tangle path");
            boundedString(content, "Tangle file content");
            assertOptionKeys(options, ["sessionId", "signal"], "Tangle write");
            if (options?.sessionId !== undefined) boundedIdentifier(options.sessionId, "Tangle write session id");
            options?.signal?.throwIfAborted();
            await awaitWithSignal(box.write?.(path, content, options), options?.signal);
            options?.signal?.throwIfAborted();
          },
        }
      : {}),
    ...(capabilities.workspace.exec && box.exec
      ? {
          async exec(command: string, options?: ExecRequest): Promise<ExecResult> {
            boundedString(command, "Tangle command");
            assertExecOptions(options);
            options?.signal?.throwIfAborted();
            const result = await awaitWithSignal(box.exec?.(command, options as never), options?.signal);
            options?.signal?.throwIfAborted();
            return execResultFromSandboxExecResult(result);
          },
        }
      : {}),
    ...(capabilities.placement
      ? {
          async placement(options?: { signal?: AbortSignal }): Promise<PlacementInfo> {
            assertOptionKeys(options, ["signal"], "Tangle placement");
            options?.signal?.throwIfAborted();
            const placement = await awaitWithSignal(
              Promise.resolve(client.describePlacement?.(box)),
              options?.signal,
            );
            options?.signal?.throwIfAborted();
            return placementInfoFromLoopPlacement(placement, box);
          },
        }
      : {}),
  };
}

function environmentTurnStream(
  box: SandboxInstanceLike, providerName: string, environmentId: string,
  prepareTurn: (input: AgentTurnInput) => Promise<AgentTurnInput>,
  prepareOptions: (options: PromptOptions) => Promise<PromptOptions>,
  onSession: (sessionId: string, executionId?: string) => void,
  usageLog: ReturnType<typeof createExecutionUsageLog>,
): AgentEnvironment["stream"] {
  return async function* (input) {
    AgentTurnInputSchema.parse(input);
    input.signal?.throwIfAborted();
    input = await prepareTurn(input);
    const expectedExecutionId = executionIdFromTurnInput(input);
    const promptOptions = await prepareOptions(
      promptOptionsFromTurnInput(input, { provider: providerName, environmentId }));
    const expectedSessionId = promptOptions.sessionId;
    if (expectedSessionId) onSession(expectedSessionId, expectedExecutionId);
    // A turn resumed after a cursor starts past its first steps, so it cannot
    // report the execution's running total.
    const stepUsage =
      input.lastEventId === undefined ? createStepUsageFold() : undefined;
    const iterator = box.streamPrompt(
      promptFromTurnInput(input),
      promptOptions,
    )[Symbol.asyncIterator]();
    // The SDK replays, rather than prompts, when both are set.
    const checkReplayRefusal =
      promptOptions.executionId !== undefined && promptOptions.lastEventId !== undefined
        ? exactReplayRefusalCheck()
        : undefined;
    let completed = false;
    try {
      while (true) {
        const next = await awaitWithSignal(iterator.next(), input.signal);
        if (next.done) {
          completed = true;
          break;
        }
        input.signal?.throwIfAborted();
        checkReplayRefusal?.(next.value);
        if (typeof next.value.data?.runtimeSessionId === "string") {
          onSession(next.value.data.runtimeSessionId, expectedExecutionId);
        }
        const converted = environmentEventFromSandboxEvent(next.value, {
          executionId: expectedExecutionId,
          sessionId: expectedSessionId,
          ...(expectedExecutionId !== undefined || expectedSessionId !== undefined
            ? { streamBound: true }
            : {}),
        });
        // The log holds execution receipts, so it records before step usage is attached.
        usageLog.record(expectedExecutionId, converted.usage);
        input.signal?.throwIfAborted();
        yield stepUsage?.observe(converted) ?? converted;
      }
    } catch (error) {
      if (
        input.signal?.aborted &&
        input.detach !== true &&
        expectedSessionId !== undefined &&
        expectedExecutionId !== undefined
      ) {
        void interruptExecutionAfterAbort(
          box,
          expectedSessionId,
          expectedExecutionId,
        );
      }
      throw error;
    } finally {
      if (!completed) {
        void Promise.resolve(iterator.return?.()).catch(() => undefined);
      }
    }
    input.signal?.throwIfAborted();
  };
}

function environmentInteractiveOperations(
  box: SandboxInstanceLike, capabilities: AgentEnvironmentCapabilities,
  providerName: string, environmentId: string,
): Pick<AgentEnvironment, "attachTerminal" | "terminal" | "startInteractive" | "interactive"> {
  const terminals =
    capabilities.interactiveTerminal?.attach === true
      ? createTangleTerminalRegistry(box)
      : undefined;
  const interactiveAgents =
    capabilities.interactiveAgent?.start === true &&
    capabilities.interactiveAgent.control === true
      ? createTangleInteractiveAgentRegistry(box, providerName, environmentId)
      : undefined;
  return {
    ...(terminals
      ? {
          attachTerminal: terminals.attach.bind(terminals),
          terminal(
            terminalSessionId: string,
            options?: { signal?: AbortSignal },
          ): AgentTerminalSession {
            boundedIdentifier(terminalSessionId, "Tangle terminal session id");
            assertOptionKeys(options, ["signal"], "Tangle terminal");
            options?.signal?.throwIfAborted();
            return terminals.get(terminalSessionId);
          },
        }
      : {}),
    ...(interactiveAgents
      ? {
          startInteractive: interactiveAgents.start.bind(interactiveAgents),
          interactive(
            ref: AgentInteractiveSessionRef,
          ): AgentInteractiveSession {
            return interactiveAgents.get(ref);
          },
        }
      : {}),
  };
}
