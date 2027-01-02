import {
  agentEnvironmentCreateInputDigest,
  createAgentEnvironmentWithIdempotency,
  AgentEnvironmentGetOptionsSchema,
} from "@tangle-network/agent-interface/environment-provider";
import type {
  AgentEnvironmentCapabilities,
  AgentEnvironmentCreateIdempotencyRecord,
  AgentEnvironmentGetOptions,
  AgentEnvironmentProvider,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import {
  agentOutputSchema,
  CONTRACT_MAX_IDENTIFIER_LENGTH,
  type AgentExactRunControlRef,
  type HarnessType,
  harnessTypeSchema,
  harnessSystemPromptIntents,
  snapshotAgentProfile,
  deepFreeze,
  ContextTransferReceiptSchema,
  WorkspaceRequestSchema,
  workspaceCwdPathForBase,
} from "@tangle-network/agent-interface";
import {
  createCliBridgeEnvironment,
  type CliBridgeEnvironment,
} from "./retained-environment.js";
import {
  lookupExactCliBridgeRun,
  type CliBridgeRunLookupInput,
} from "./retained-control.js";
import {
  cachedCliBridgeCapabilityDiscovery,
  narrowCliBridgeCapabilities,
} from "./capability-discovery.js";
import {
  supportsCliBridgeNativeInteractions,
} from "./retained-native.js";
import {
  createCliBridgeContextTransfer,
  lookupCliBridgeContextByEnvironment,
  lookupCliBridgeContext,
} from "./context-transfer.js";
import {
  assertCliBridgeProviderOptions,
  type CliBridgeProviderOptions,
} from "./provider-options.js";
import { cachedCliBridgeInteractiveAgentDiscovery } from "./interactive.js";
import { narrowedCliBridgeObservation } from "./observation.js";
import {
  cliBridgeEnvironmentId,
  optionalCliBridgeEnvironmentRoute,
} from "./environment-identity.js";
import {
  listCliBridgeNativeSessions,
  listCliBridgeRunnerCommands,
  type CliBridgeNativeSessionEntry,
  type CliBridgeNativeSessionsInput,
  type CliBridgeRunnerCommand,
  type CliBridgeRunnerCommandsInput,
} from "./runner-listings.js";
import { resolveBridgeModel } from "./wire.js";

export type { CliBridgeProviderOptions } from "./provider-options.js";
export type { CliBridgeExecution } from "./provider-options.js";
export type { CliBridgeEnvironment } from "./retained-environment.js";
export { MAX_CLI_BRIDGE_TIMEOUT_MS } from "./provider-options.js";
export type { CliBridgeRunLookupInput } from "./retained-control.js";
export { cliBridgeControls, type CliBridgeControls } from "./controls.js";
export { safeEndpointFromBaseUrl } from "./observation.js";
export {
  CliBridgeCancellationUnprovenError,
  CliBridgeEnvironmentCloseError,
  CliBridgeRunEndUnprovenError,
  CliBridgeSessionCloseUnprovenError,
  closeExactCliBridgeSession,
} from "./retained-control.js";
export { CliBridgeInteractiveError } from "./interactive.js";
export {
  CliBridgeListingError,
  type CliBridgeNativeSessionEntry,
  type CliBridgeNativeSessionsInput,
  type CliBridgeRunnerCommand,
  type CliBridgeRunnerCommandsInput,
} from "./runner-listings.js";

export interface CliBridgeProvider extends AgentEnvironmentProvider {
  create(input: CreateAgentEnvironmentInput): Promise<CliBridgeEnvironment>;
  get(id: string, options?: AgentEnvironmentGetOptions): Promise<CliBridgeEnvironment | null>;
  /** Recover the server-issued digest for one pre-dispatch retained admission. */
  lookupRun(input: CliBridgeRunLookupInput): Promise<AgentExactRunControlRef | null>;
  /**
   * The commands the runner of one retained session offers. A turn whose text starts with
   * `/name` runs one. Empty when that runner does not list its commands.
   */
  runnerCommands(input: CliBridgeRunnerCommandsInput): Promise<CliBridgeRunnerCommand[]>;
  /**
   * The sessions a runner started itself under one working directory, newest first. A create
   * with `providerOptions.nativeSessionId` continues one.
   */
  nativeSessions(input: CliBridgeNativeSessionsInput): Promise<CliBridgeNativeSessionEntry[]>;
}

export function createCliBridgeProvider(
  options: CliBridgeProviderOptions,
): CliBridgeProvider {
  assertCliBridgeProviderOptions(options);
  if (options.capabilities?.create?.workspaceSnapshot === true) {
    throw new Error("CLI Bridge provider does not support portable workspace snapshots");
  }
  const name = options.name ?? "cli-bridge";
  const createRecords = new Map<
    string,
    AgentEnvironmentCreateIdempotencyRecord<CliBridgeEnvironment>
  >();
  // What each environment this provider created was created from. `get` rebuilds that
  // environment from it, so a later attempt in this process can prove ownership through the
  // recorded metadata and re-dispatch the same turn identity. The create input's signal belongs
  // to that create call, so it is not kept.
  const created = new Map<string, CreatedCliBridgeEnvironment>();
  const forgetCreated = (id: string, record: CreatedCliBridgeEnvironment) => () => {
    if (created.get(id) === record) created.delete(id);
  };
  const configuredBackend = selectedBackendFromRoute(options.defaultModel);
  const discoverCapabilities = cachedCliBridgeCapabilityDiscovery(options);
  const discoverInteractiveAgent = cachedCliBridgeInteractiveAgentDiscovery(options);
  const remotelyVerifiedRoutes = new Set<string>();
  // The observation surfaces are declared as intent and narrowed to the
  // sources this bridge can put a value on, so the environment offers the
  // operation exactly where the document claims it.
  const localCapabilities = (
    selectedBackend?: string,
    allowNativeInteractions = false,
  ): AgentEnvironmentCapabilities => {
    const parsedHarness = harnessTypeSchema.safeParse(selectedBackend);
    const adapter = defaultCliBridgeCapabilities(
      parsedHarness.success ? parsedHarness.data : undefined,
    );
    const declared = options.capabilities === undefined
      ? adapter
      : narrowCliBridgeCapabilities(adapter, options.capabilities);
    const narrowed = declared.observation === undefined
      ? declared
      : {
          ...declared,
          observation: narrowedCliBridgeObservation(declared.observation, options),
        };
    if (allowNativeInteractions && supportsCliBridgeNativeInteractions(narrowed)) {
      return narrowed;
    }
    const { interactions: _interactions, ...withoutInteractions } = narrowed;
    return withoutInteractions;
  };
  const resolveRouteCapabilities = (
    selectedBackend?: string,
    model?: string,
    allowNativeInteractions = false,
    discoverRemote = false,
  ): AgentEnvironmentCapabilities | Promise<AgentEnvironmentCapabilities> => {
    const local = localCapabilities(selectedBackend, allowNativeInteractions);
    if (options.capabilities !== undefined) return local;
    if (model === undefined) return withoutRemoteRetainedCapabilities(local);
    if (!discoverRemote) return withoutRemoteRetainedCapabilities(local);
    return discoverCapabilities(model).then((reported) => {
      return narrowCliBridgeCapabilities(local, reported, {
        preserveAdapterObservation: true,
      });
    });
  };
  // The terminal belongs to the Bridge and the runner's binary, not to a model route, so it is
  // asked for beside every document this provider resolves, and only when the caller opted in.
  const resolveCapabilities = (
    selectedBackend?: string,
    model?: string,
    allowNativeInteractions = false,
    discoverRemote = false,
  ): AgentEnvironmentCapabilities | Promise<AgentEnvironmentCapabilities> => {
    const document = resolveRouteCapabilities(
      selectedBackend,
      model,
      allowNativeInteractions,
      discoverRemote,
    );
    const harness = harnessTypeSchema.safeParse(selectedBackend);
    if (options.interactiveAgent !== true || !harness.success) return document;
    return Promise.all([document, discoverInteractiveAgent(harness.data)]).then(
      ([capabilities, interactiveAgent]) =>
        interactiveAgent === undefined ? capabilities : { ...capabilities, interactiveAgent },
    );
  };
  const createEnvironment = async (
    input: CreateAgentEnvironmentInput,
  ): Promise<CliBridgeEnvironment> => {
    if (input.workspace?.snapshot !== undefined) {
      throw new Error("CLI Bridge provider does not support portable workspace snapshots");
    }
    if (typeof input.profile === "string") {
      throw new Error(
        `createCliBridgeProvider requires an inline AgentProfile; named profile "${input.profile}" is unsupported`,
      );
    }
    const workspace = input.workspace === undefined
      ? undefined
      : WorkspaceRequestSchema.parse(input.workspace);
    workspaceCwdPathForBase(workspace?.cwd, "host", "CLI Bridge");
    const profile = snapshotAgentProfile(input.profile);
    const schema = input.providerOptions?.outputSchema;
    const environmentInput: CreateAgentEnvironmentInput = {
      ...input,
      profile,
      ...(workspace === undefined ? {} : { workspace }),
      ...(schema === undefined
        ? {}
        : {
            providerOptions: {
              ...input.providerOptions,
              outputSchema: agentOutputSchema.parse(schema),
            },
          }),
    };
    const selectedBackend = selectedBackendFromInput(
      environmentInput,
      configuredBackend,
    );
    const hasEnvironmentModel = selectedBackend !== undefined ||
      options.defaultModel !== undefined ||
      profile.model?.default !== undefined;
    const model = hasEnvironmentModel
      ? resolveBridgeModel(options, environmentInput, {}, profile)
      : undefined;
    const environmentId = input.requestedId ?? cliBridgeEnvironmentId(
      { backend: selectedBackend, model },
      agentEnvironmentCreateInputDigest(environmentInput),
      input.idempotencyKey,
    );
    assertRequestedEnvironmentId(environmentId);
    const { signal: _signal, ...recordedInput } = environmentInput;
    // The reported document selects the route, so this decides only when create asks for it.
    // A Pi create has always asked. Any other runner is asked once `provider.capabilities()`
    // has read its route, and structured output must discover native retained support on its
    // exact route before create.
    const discoverRoute = selectedBackend === "pi" ||
      schema !== undefined ||
      (model !== undefined && remotelyVerifiedRoutes.has(model));
    const capabilities = await resolveCapabilities(selectedBackend, model, true, discoverRoute);
    const record: CreatedCliBridgeEnvironment = {
      environmentInput: recordedInput,
      ...(discoverRoute ? { capabilities } : {}),
      selectedBackend,
      selectedModel: model,
    };
    const environment = createCliBridgeEnvironment({
      options,
      providerName: name,
      environmentInput,
      environmentId,
      allowDispatch: true,
      cancelRunsOnDestroy: true,
      creation: "created",
      capabilities,
      selectedModel: model,
      onDestroyed: forgetCreated(environmentId, record),
    });
    created.set(environmentId, record);
    return environment;
  };
  return {
    name,
    contextTransfer: createCliBridgeContextTransfer(options),
    lookupRun: (input) => lookupExactCliBridgeRun(options, name, input),
    runnerCommands: (input) => listCliBridgeRunnerCommands(options, input),
    nativeSessions: (input) => listCliBridgeNativeSessions(options, input),
    capabilities: () => {
      if (options.defaultModel !== undefined) {
        remotelyVerifiedRoutes.add(options.defaultModel);
      }
      return resolveCapabilities(configuredBackend, options.defaultModel, true, true);
    },
    create(input) {
      return createAgentEnvironmentWithIdempotency(
        createRecords,
        input,
        createEnvironment,
      );
    },
    async get(id, getOptions) {
      if (id.length === 0 || id.trim() !== id) {
        throw new Error("cli-bridge environment id must be non-empty and have no outer whitespace");
      }
      if (getOptions !== undefined && "readOnly" in getOptions) throw new Error("CLI Bridge does not support read-only environment discovery");
      const operation = AgentEnvironmentGetOptionsSchema.parse(getOptions ?? {});
      operation.signal?.throwIfAborted();
      const accepted = operation.contextTransfer;
      if (accepted !== undefined) {
        if (accepted.profile === undefined) throw new Error("CLI Bridge attachment requires the accepted exact profile");
        if (accepted.workspace?.snapshot !== undefined) throw new Error("CLI Bridge provider does not support portable workspace snapshots");
        const destination = accepted.plan.destination;
        if (destination.provider !== name || (destination.environmentId !== undefined && destination.environmentId !== id)) {
          throw new Error("CLI Bridge attachment targets another provider or environment");
        }
        const backend = destination.runner;
        const environmentInput: CreateAgentEnvironmentInput = { profile: snapshotAgentProfile(accepted.profile), backend,
          ...(accepted.workspace === undefined ? {} : { workspace: accepted.workspace }),
          ...(accepted.resources === undefined ? {} : { resources: accepted.resources }),
          idempotencyKey: accepted.operationId };
        const model = resolveBridgeModel({ ...options, defaultModel: undefined }, environmentInput,
          { model: destination.model ?? accepted.profile.model?.default ?? backend }, accepted.profile);
        const attachedOptions = { ...options, defaultModel: model };
        const capabilities = await resolveCapabilities(backend, model, true, true);
        if (capabilities.contextTransfer?.attach !== true) throw new Error("CLI Bridge context transfer attachment is unsupported by the selected deployment");
        const transfer = await lookupCliBridgeContext(options, accepted, operation.signal);
        if (transfer === undefined || (transfer.status !== "accepted" && transfer.status !== "replayed") || transfer.environmentId !== id) {
          throw new Error("CLI Bridge attachment requires an available exact transfer receipt");
        }
        operation.signal?.throwIfAborted();
        // The Bridge admits an imported session's turns on its one-shot route only: the import
        // leaves a session that the retained session API refuses to start (409, "owned by the
        // legacy session API"). The attached environment therefore runs one-shot, and its document
        // says so, even when the route offers a native session to a session that was not imported.
        return createCliBridgeEnvironment({
          options: attachedOptions, providerName: name, environmentId: id, environmentInput,
          allowDispatch: true, cancelRunsOnDestroy: false, capabilities: withoutNativeSession(capabilities),
          selectedModel: model,
          acceptedContextTransfer: accepted,
          contextTransferReceipt: deepFreeze(ContextTransferReceiptSchema.parse(transfer)),
        });
      }
      const record = created.get(id);
      if (record !== undefined) {
        // A document create published without asking the Bridge cannot state retained control,
        // and a caller that reads this environment's document would take that for a refusal.
        // The route is asked here instead, as it is for an environment rebuilt from its id.
        // Its turns ran one-shot, so the rebuild keeps that transport: a turn identity the
        // Bridge already holds must reattach to its run, not open a native session beside it.
        const capabilities = record.capabilities ??
          withoutNativeSession(
            await resolveCapabilities(record.selectedBackend, record.selectedModel, true, true),
          );
        // The environment can be destroyed while the Bridge answers. It then has no create
        // record and is rebuilt from its id below.
        if (created.get(id) === record) {
          return createCliBridgeEnvironment({
            options,
            providerName: name,
            environmentId: id,
            environmentInput: record.environmentInput,
            capabilities,
            selectedModel: record.selectedModel,
            allowDispatch: true,
            // The same destroy contract as the environment `create` returned: runs this handle
            // dispatched are cancelled. Runtime keeps a pending execution's environment between
            // attempts and stops a live turn by exact cancellation before it destroys anything.
            cancelRunsOnDestroy: true,
            onDestroyed: forgetCreated(id, record),
          });
        }
      }
      const ownedRoute = optionalCliBridgeEnvironmentRoute(id);
      const transfer = ownedRoute === undefined
        ? await lookupCliBridgeContextByEnvironment(options, id, operation.signal)
        : undefined;
      const backend = ownedRoute?.backend ?? transfer?.destination.runner;
      const destinationModel = transfer?.destination.model;
      const model = ownedRoute?.model ?? (
        destinationModel === undefined || destinationModel === backend || destinationModel.startsWith(`${backend}/`)
          ? destinationModel ?? backend
          : `${backend}/${destinationModel}`
      );
      if (ownedRoute === undefined && transfer === undefined) return null;
      return createCliBridgeEnvironment({
        options,
        providerName: name,
        environmentInput: {
          profile: { name: "reconnected" },
          ...(backend === undefined ? {} : { backend }),
          idempotencyKey: id,
        },
        environmentId: id,
        allowDispatch: false,
        cancelRunsOnDestroy: false,
        capabilities: await resolveCapabilities(
          backend,
          model,
          true,
          true,
        ),
        selectedModel: model,
      });
    },
  };
}

interface CreatedCliBridgeEnvironment {
  readonly environmentInput: CreateAgentEnvironmentInput;
  /**
   * The document create published, kept when create resolved it with route discovery. When
   * create skipped discovery, `get` resolves the route's document itself.
   */
  readonly capabilities?: AgentEnvironmentCapabilities;
  readonly selectedBackend?: string;
  readonly selectedModel?: string;
}

function withoutRemoteRetainedCapabilities(
  capabilities: AgentEnvironmentCapabilities,
): AgentEnvironmentCapabilities {
  const {
    retainedControl: _retainedControl,
    nativeContinuation: _nativeContinuation,
    contextTransfer: _contextTransfer,
    interactions: _interactions,
    structuredOutput: _structuredOutput,
    ...local
  } = capabilities;
  return local;
}

/** The document of an environment whose turns run one-shot on a route that also offers native sessions. */
function withoutNativeSession(
  capabilities: AgentEnvironmentCapabilities,
): AgentEnvironmentCapabilities {
  const {
    nativeContinuation: _nativeContinuation,
    interactions: _interactions,
    ...oneShot
  } = capabilities;
  return oneShot;
}

function selectedBackendFromInput(
  input: CreateAgentEnvironmentInput,
  configuredBackend?: string,
): string | undefined {
  if (input.backend !== undefined) return input.backend;
  if (typeof input.profile !== "string" && input.profile.harness !== undefined) {
    return input.profile.harness;
  }
  return configuredBackend;
}

function selectedBackendFromRoute(route: string | undefined): HarnessType | undefined {
  const candidate = route?.split("/", 1)[0];
  const parsed = harnessTypeSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function assertRequestedEnvironmentId(value: string): void {
  if (
    value.length === 0 ||
    value.length > CONTRACT_MAX_IDENTIFIER_LENGTH ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)
  ) {
    throw new Error(
      `cli-bridge requested environment id must be 1-${CONTRACT_MAX_IDENTIFIER_LENGTH} URL-safe characters`,
    );
  }
}

/** Bridge capabilities. The adapter forwards an AgentProfile and does not own harness prompt controls. */
export function defaultCliBridgeCapabilities(
  harness?: HarnessType,
): AgentEnvironmentCapabilities {
  return {
    profile: {
      namedProfiles: false,
      systemPrompt: harnessSystemPromptIntents(harness),
      instructions: true,
      tools: true,
      permissions: true,
      mcp: true,
      subagents: true,
      resources: {
        files: true,
        instructions: true,
        tools: true,
        skills: true,
        agents: true,
        commands: true,
      },
      hooks: false,
      modes: true,
      runtimeUpdate: false,
      validation: false,
    },
    streaming: { live: true, replay: true, detach: true, turnIdempotency: true },
    sessions: { continue: true, list: false, messages: false },
    retainedControl: {
      exactRunIdentity: true,
      resultIdentity: true,
      eventIdentity: true,
      cancellationIdempotency: true,
      ...(harness === "opencode" ? { toolChoiceNone: true as const } : {}),
    },
    contextTransfer: {
      freshSession: true,
      requestIdempotency: true,
      lookup: true,
      attach: true,
    },
    ...(harness === "pi"
      ? {
          nativeContinuation: {
            atomicBoundary: true,
            requestIdempotency: true,
            admissionControl: true,
          },
        }
      : {}),
    ...(harness === "pi"
      ? {
          interactions: {
            kinds: ["permission"],
            answerFieldTypes: ["select"],
            responseScopes: ["interaction"],
            secretAnswers: false,
            concurrentRequests: false,
            replay: true,
            responseIdempotency: true,
          },
        }
      : {}),
    ...(harness === "claude-code" || harness === "opencode" ? { structuredOutput: { jsonSchema: true } } : {}),
    workspace: {
      read: false,
      write: false,
      exec: false,
      git: false,
      upload: false,
      download: false,
      cwdBases: { repository: false, host: true },
    },
    branching: { checkpoint: false, fork: false },
    placement: true,
    usage: true,
    confidential: false,
    create: { runtimeAttachments: { mcp: true } },
    // cli-bridge measures turn cost and forwarding. It provisions no compute and holds no account.
    observation: {
      identity: true,
      lifecycle: true,
      endpoint: true,
      placement: true,
      resources: false,
      resourceUse: false,
      modelUsage: true,
      computeBilling: false,
      accountUsage: false,
    },
  };
}
