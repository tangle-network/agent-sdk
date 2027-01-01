import {
  assertCliAuthReferenceSupported,
  cliAuthReferenceSchema,
} from "@tangle-network/sandbox/auth";
import * as sandboxSdk from "@tangle-network/sandbox";
import {
  parseBackendType,
  SANDBOX_RUNTIMES,
  type BackendType,
  type CreateSandboxOptions,
  type RouterRoutingOptions,
} from "@tangle-network/sandbox";
import {
  AgentEnvironmentEgressAllowDomainSchema,
  AgentEnvironmentEgressPolicySchema,
  WorkspaceRequestSchema,
  workspaceCwdPathForBase,
} from "@tangle-network/agent-interface/environment-provider";
import type {
  AgentEnvironmentEgressPolicy,
  AgentProfileRef,
  CreateAgentEnvironmentInput,
  WorkspaceRequest,
} from "@tangle-network/agent-interface/environment-provider";
import {
  assertBoundedJson,
  boundedIdentifier,
  boundedString,
  MAX_ARRAY_LENGTH,
  MAX_MAP_ENTRIES,
  PROFILE_AT_BACKEND_PROFILE,
  PROFILE_AT_ROOT,
} from "./tangle-contract-safety.js";
import { profileCredentialSource } from "./model-credential-source.js";
import { sandboxResourcesFromResourceRequest } from "./tangle-resources.js";
import { tangleRuntimeAttachments } from "./tangle-runtime-attachments.js";
import { agentOutputSchema, canonicalCandidateDigest, deepFreeze, type AgentOutputSchema } from "@tangle-network/agent-interface";
import { assertProxySecretAliases, captureProxySecrets, mergeProxySecrets, proxySecretsFromInput, sandboxSecretBindingIdentity } from "./tangle-proxy-secrets.js";
import type { TangleCreateSandboxOptions, TangleModelCredentials } from "./tangle-types.js";

/** Immutable create evidence used to bind a later native resume to its restored snapshot. */
export const NATIVE_RESUME_CHECKPOINT_METADATA_KEY = "tangleNativeResumeCheckpointId";
export const AUTHORED_OUTPUT_METADATA_KEY = "tangleAuthoredOutputSchemaDigest";
export const MODEL_SEND_BUDGET_METADATA_KEY = "tangleModelSendBudget";

// Older SDKs carry only monetary terms. Rely on the installed SDK's parser
// and proof reader together, so an old client cannot silently drop a grant.
export const validateModelSendBudgetRequest = (sandboxSdk as typeof sandboxSdk & {
  validateModelSendBudgetRequest?: (value: unknown, proof: { receipt: unknown } | { idempotencyKey: string | undefined }) =>
    NonNullable<CreateSandboxOptions["modelSendBudget"]>;
}).validateModelSendBudgetRequest;

export function retainedOutputSchemaDigest(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value)) {
    throw new Error("Tangle retained outputSchema digest is invalid");
  }
  return value;
}

/** The published Sandbox SDK forwards canonical profile extensions without typing every field. */
export function sandboxOutputSchema(profile: object | undefined): AgentOutputSchema | undefined {
  return profile && "outputSchema" in profile && profile.outputSchema !== undefined
    ? agentOutputSchema.parse(profile.outputSchema)
    : undefined;
}

export function captureModelCredentials(
  value: TangleModelCredentials | undefined,
): TangleModelCredentials | undefined {
  if (value === undefined) return undefined;
  assertBoundedJson(value, "Tangle modelCredentials");
  if (value && typeof value === "object" && !Array.isArray(value) && "cliAuth" in value) {
    if (Object.keys(value).some((key) => key !== "cliAuth" && key !== "proxySecrets")) {
      throw new Error("Tangle native modelCredentials accepts only cliAuth and proxySecrets");
    }
    const parsed = cliAuthReferenceSchema.safeParse(value.cliAuth);
    if (!parsed.success) throw new Error("Tangle modelCredentials cliAuth must be a valid stored-secret reference");
    return deepFreeze({ cliAuth: parsed.data, ...(value.proxySecrets === undefined ? {} : { proxySecrets: captureProxySecrets(value.proxySecrets) }) });
  }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((key) => key !== "apiKeyEnv" && key !== "baseUrl" && key !== "proxySecrets")) {
    throw new Error("Tangle modelCredentials accepts only apiKeyEnv, baseUrl and proxySecrets");
  }
  const { apiKeyEnv, baseUrl } = value as { apiKeyEnv: string; baseUrl: string };
  if (typeof apiKeyEnv !== "string" || apiKeyEnv.length > 128 ||
    !/^[A-Z_][A-Z0-9_]*$/.test(apiKeyEnv)) {
    throw new Error("Tangle modelCredentials apiKeyEnv must be a stored secret name");
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Tangle modelCredentials baseUrl must be an HTTP(S) endpoint");
  }
  if (typeof baseUrl !== "string" || baseUrl.length > 2048 || /\s/.test(baseUrl) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash) {
    throw new Error("Tangle modelCredentials baseUrl must be an HTTP(S) endpoint without credentials, query, or fragment");
  }
  return deepFreeze({ apiKeyEnv, baseUrl, ...(value.proxySecrets === undefined ? {} : { proxySecrets: captureProxySecrets(value.proxySecrets) }) });
}

const CREATE_PROVIDER_OPTIONS: readonly string[] = ["routing", "outputSchema", "modelSendBudget", "runtime"];
const ROUTING_FIELD_LIST = ["only", "allowFallbacks", "requireModel", "caching"] as const;

// Pinned to the SDK's RouterRoutingOptions in both directions, so a routing
// field the SDK adds or removes fails this build instead of being refused or
// dropped at run time.
type Exhaustive<T extends never> = T;
type UncoveredRoutingField = Exhaustive<
  Exclude<keyof RouterRoutingOptions, (typeof ROUTING_FIELD_LIST)[number]>
>;
type StaleRoutingField = Exhaustive<
  Exclude<(typeof ROUTING_FIELD_LIST)[number], keyof RouterRoutingOptions>
>;
export type RoutingFieldCoverage = [UncoveredRoutingField, StaleRoutingField];

/**
 * Read create `providerOptions.routing`: the Tangle
 * Router provider routing every model call in the environment uses.
 *
 * Routing is fixed when the sandbox is created; the Sandbox SDK refuses it on
 * a turn. The same options object can carry a native output schema.
 */
export function createRoutingFromProviderOptions(
  providerOptions: Record<string, unknown> | undefined,
): RouterRoutingOptions | undefined {
  if (providerOptions === undefined) return undefined;
  if (!providerOptions || typeof providerOptions !== "object" || Array.isArray(providerOptions)) {
    throw new Error("Tangle create providerOptions must be a JSON object");
  }
  assertBoundedJson(providerOptions, "Tangle create providerOptions");
  if (Object.keys(providerOptions).some((key) => !CREATE_PROVIDER_OPTIONS.includes(key))) {
    throw new Error(`Tangle create providerOptions accept only ${CREATE_PROVIDER_OPTIONS.join(", ")}`);
  }
  const routing = providerOptions.routing;
  if (routing === undefined) return undefined;
  if (!routing || typeof routing !== "object" || Array.isArray(routing)) {
    throw new Error("Tangle create providerOptions.routing must be an object");
  }
  const fields = routing as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !(ROUTING_FIELD_LIST as readonly string[]).includes(key))) {
    throw new Error(`Tangle create providerOptions.routing accepts only ${ROUTING_FIELD_LIST.join(", ")}`);
  }
  const { only, allowFallbacks, requireModel, caching } = fields;
  if (only !== undefined) {
    if (!Array.isArray(only) || only.length === 0 || only.length > MAX_ARRAY_LENGTH) {
      throw new Error("Tangle create providerOptions.routing.only must be a non-empty list of Router provider ids");
    }
    for (const provider of only) boundedIdentifier(provider, "Tangle routing provider id");
  }
  for (const [name, value] of [["allowFallbacks", allowFallbacks], ["requireModel", requireModel]] as const) {
    if (value !== undefined && typeof value !== "boolean") {
      throw new Error(`Tangle create providerOptions.routing.${name} must be a boolean`);
    }
  }
  if (caching !== undefined && caching !== "auto") {
    throw new Error('Tangle create providerOptions.routing.caching must be "auto"');
  }
  return {
    ...(only === undefined ? {} : { only: [...(only as string[])] }),
    ...(allowFallbacks === undefined ? {} : { allowFallbacks: allowFallbacks as boolean }),
    ...(requireModel === undefined ? {} : { requireModel: requireModel as boolean }),
    ...(caching === undefined ? {} : { caching: "auto" as const }),
  };
}

/** Read create `providerOptions.runtime`: whether the sandbox is a container or a microVM. */
function createRuntimeFromInput(input: CreateAgentEnvironmentInput): CreateSandboxOptions["runtime"] {
  const requested = input.providerOptions?.runtime;
  if (requested === undefined) return undefined;
  const runtime = SANDBOX_RUNTIMES.find((name) => name === requested);
  if (runtime === undefined) {
    throw new Error(`Tangle create providerOptions.runtime must be one of ${SANDBOX_RUNTIMES.join(", ")}`);
  }
  return runtime;
}

/** Runtime lowers its authored policy into create options; direct callers can use the profile. */
export function createOutputSchemaFromInput(input: CreateAgentEnvironmentInput): AgentOutputSchema | undefined {
  const profile = typeof input.profile === "string" ? undefined : input.profile.outputSchema;
  const option = input.providerOptions?.outputSchema;
  if (option === undefined) return profile === undefined ? undefined : agentOutputSchema.parse(profile);
  const schema = agentOutputSchema.parse(option);
  if (profile !== undefined && canonicalCandidateDigest(profile) !== canonicalCandidateDigest(schema)) {
    throw new Error("Tangle profile.outputSchema conflicts with providerOptions.outputSchema");
  }
  return schema;
}

export function sandboxOptionsFromCreateInput(
  input: CreateAgentEnvironmentInput,
  defaultBackend?: BackendType,
  parsedWorkspace?: WorkspaceRequest,
  modelCredentials?: TangleModelCredentials,
  subscriptionSelection = false,
): TangleCreateSandboxOptions {
  const workspace = assertCreateInputShape(input, parsedWorkspace) ?? {};
  const profile = inlineAgentProfile(input.profile);
  const backend =
    input.backend === undefined
      ? parseBackendType(defaultBackend ?? profile.harness ?? "opencode")
      : (input.backend as BackendType);
  const outputSchema = createOutputSchemaFromInput(input);
  assertNoInlineSecretValues(input, workspace);
  const nativeCredentials = modelCredentials !== undefined && "cliAuth" in modelCredentials;
  const selectedSecret = nativeCredentials ? modelCredentials.cliAuth?.secretEnv : modelCredentials?.apiKeyEnv;
  const proxySecrets = mergeProxySecrets(proxySecretsFromInput(input), modelCredentials?.proxySecrets);
  assertProxySecretAliases(proxySecrets, input.env, input.secrets);
  const proxySelected = proxySecrets?.some((binding) => binding.envName === selectedSecret || binding.secretRef.key === selectedSecret) === true ||
    (Array.isArray(input.secrets) && input.secrets.some((entry) => typeof entry !== "string" && entry.name === selectedSecret)) === true;
  if (modelCredentials !== undefined && selectedSecret === undefined) {
    throw new Error("Tangle modelCredentials must select a stored secret");
  }
  if ((nativeCredentials || subscriptionSelection) &&
    (profile.harness === undefined || profile.harness !== backend)) {
    throw new Error("Tangle selected modelCredentials must use the exact profile harness");
  }
  if (nativeCredentials) {
    if (profileCredentialSource(profile) !== "subscription") {
      throw new Error("Tangle native credentials require subscription intent in the exact profile");
    }
    assertCliAuthReferenceSupported(backend, modelCredentials);
  }
  if (selectedSecret !== undefined && Object.hasOwn(input.env ?? {}, selectedSecret)) {
    throw new Error("Tangle modelCredentials cannot shadow a stored secret with inline environment data");
  }
  const requestedSecrets = Array.isArray(input.secrets) ? input.secrets : undefined;
  const secrets = input.secrets === "all" ? "all" : selectedSecret !== undefined && !proxySelected
    ? [...new Set([...(requestedSecrets ?? []), selectedSecret])]
    : requestedSecrets ?? (proxySecrets === undefined ? undefined : []);
  if (Array.isArray(secrets) && secrets.length > MAX_ARRAY_LENGTH) throw new Error("Tangle selected credential exceeds the stored-secret grant bound");
  const recordsCredential = nativeCredentials || subscriptionSelection;
  if (recordsCredential && Object.hasOwn(input.metadata ?? {}, "modelCredentials")) {
    throw new Error("Tangle credential selection owns metadata.modelCredentials");
  }
  if (Object.hasOwn(input.metadata ?? {}, NATIVE_RESUME_CHECKPOINT_METADATA_KEY)) {
    throw new Error("Tangle owns the native resume checkpoint metadata");
  }
  const metadata = {
    ...input.metadata,
    ...(recordsCredential ? { modelCredentials } : {}),
    ...(workspace.checkpoint === undefined ? {} : {
      [NATIVE_RESUME_CHECKPOINT_METADATA_KEY]: boundedIdentifier(
        workspace.checkpoint.checkpointId,
        "Tangle native resume checkpoint id",
      ),
    }),
  };
  const routing = createRoutingFromProviderOptions(input.providerOptions);
  const runtime = createRuntimeFromInput(input);
  if (input.metadata) assertBoundedRecord(input.metadata, "Tangle metadata");
  if (input.name !== undefined) {
    boundedString(input.name, "Tangle environment name");
    if (!input.name) throw new Error("Tangle environment name cannot be empty");
  }
  if (input.backend !== undefined) boundedIdentifier(input.backend, "Tangle backend");
  if (input.env !== undefined) assertStringRecord(input.env, "Tangle");
  if (workspace.providerOptions && Object.keys(workspace.providerOptions).length > 0) {
    throw new Error("Tangle workspace providerOptions are not supported");
  }
  const workspaceCwd = workspaceCwdPathForBase(
    workspace.cwd ?? (workspace.checkpoint === undefined && workspace.repoUrl === undefined
      ? { base: "repository", path: "workspace" }
      : undefined),
    "repository",
    "Tangle",
  );
  const restore = sandboxRestoreFromCheckpoint(workspace.checkpoint);
  if (input.resources?.providerOptions && Object.keys(input.resources.providerOptions).length > 0) {
    throw new Error("Tangle resource providerOptions are not supported");
  }
  if (input.resources?.providerOptions) assertBoundedRecord(input.resources.providerOptions, "Tangle resource providerOptions");
  if (input.idempotencyKey !== undefined) {
    boundedIdentifier(input.idempotencyKey, "Tangle idempotency key");
  }
  if (input.billingOwner !== undefined) {
    boundedIdentifier(input.billingOwner, "Tangle billing owner");
  }
  const maxLifetimeSeconds = wholeSecondsOf(input.maxLifetimeMs, "maxLifetimeMs");
  const idleTimeoutSeconds = wholeSecondsOf(input.idleTimeoutMs, "idleTimeoutMs");
  const deleteAfterStoppedSeconds = wholeSecondsOf(input.deleteAfterStoppedMs, "deleteAfterStoppedMs");
  const retain = input.retain;
  const resources = sandboxResourcesFromResourceRequest(input.resources);
  // Sandbox injects secrets by name from its own store. Accepting a name/value
  // record and dropping it would create an environment with no credentials and
  // no error, surfacing later as an unexplained tool failure.
  const environment = workspace.image ?? workspace.environment;
  const mapped: TangleCreateSandboxOptions = {
    ...(environment !== undefined ? { environment } : {}),
    ...(workspaceCwd === undefined ? {} : { cwd: workspaceCwd }),
    ...(workspace.repoUrl
      ? {
          git: {
            url: boundedString(workspace.repoUrl, "Tangle repository URL"),
            ...(workspace.gitRef ? { ref: boundedIdentifier(workspace.gitRef, "Tangle git ref") } : {}),
          },
        }
      : {}),
    ...(resources ? { resources } : {}),
    ...(runtime === undefined ? {} : { runtime }),
    ...(restore ?? {}),
    ...(input.env ? { env: input.env } : {}),
    ...(maxLifetimeSeconds === undefined ? {} : { maxLifetimeSeconds }),
    ...(idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds }),
    ...(deleteAfterStoppedSeconds === undefined ? {} : { deleteAfterStoppedSeconds }),
    ...(retain === undefined ? {} : { retain: { paths: [...retain.paths] } }),
    ...(secrets === undefined ? {} : { secrets }),
    ...(proxySecrets === undefined ? {} : { proxySecrets }),
    ...(input.egress === undefined ? {} : { egressPolicy: sandboxEgressPolicy(input.egress) }),
    ...(input.billingOwner === undefined ? {} : { billingOwnerId: input.billingOwner }),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
    backend: {
      type: backend,
      profile: (outputSchema === undefined ? profile : { ...profile, outputSchema }) as NonNullable<CreateSandboxOptions["backend"]>["profile"],
      ...(modelCredentials === undefined ? {} : {
        model: "cliAuth" in modelCredentials
          ? { cliAuth: modelCredentials.cliAuth, authMode: "oauth" as const } : { apiKeyEnv: modelCredentials.apiKeyEnv, baseUrl: modelCredentials.baseUrl },
      }),
      ...(input.runtimeAttachments === undefined ? {} : {
        runtimeAttachments: tangleRuntimeAttachments(input.runtimeAttachments, profile),
      }),
      ...(routing === undefined ? {} : { routing }),
    },
  };
  return mapped;
}

/**
 * Project a portable workspace checkpoint onto the Sandbox restore fields.
 *
 * A Tangle checkpoint is a snapshot of its source box, and Sandbox names a snapshot by the pair
 * (snapshot id, source box id). The source box may already be deleted.
 */
export function sandboxRestoreFromCheckpoint(
  checkpoint: WorkspaceRequest["checkpoint"],
): { fromSnapshot: string; fromSandboxId: string } | undefined {
  if (checkpoint === undefined) return undefined;
  return {
    fromSnapshot: boundedIdentifier(checkpoint.checkpointId, "Tangle workspace checkpoint id"),
    fromSandboxId: boundedIdentifier(checkpoint.source.environmentId, "Tangle workspace checkpoint source"),
  };
}

/** Strict allowlists remain exact; implicit domains stay disabled. */
function sandboxEgressPolicy(
  policy: AgentEnvironmentEgressPolicy,
): NonNullable<CreateSandboxOptions["egressPolicy"]> {
  const parsed = AgentEnvironmentEgressPolicySchema.parse(policy);
  if (parsed.mode !== "strict") return { mode: parsed.mode };
  return {
    mode: "strict",
    ...(parsed.allowDomains === undefined ? {} : { allowDomains: [...parsed.allowDomains] }),
  };
}

/** Reject value-bearing secret maps before any custom mapper can drop them. */
export function assertNoInlineSecretValues(input: CreateAgentEnvironmentInput, parsedWorkspace?: WorkspaceRequest): void {
  createRoutingFromProviderOptions(input.providerOptions);
  if (input.workspace?.providerOptions !== undefined) {
    const workspace = parsedWorkspace ?? WorkspaceRequestSchema.parse(input.workspace);
    if (workspace.providerOptions && Object.keys(workspace.providerOptions).length > 0) {
      throw new Error("Tangle workspace providerOptions are not supported");
    }
  }
  if (input.resources?.providerOptions !== undefined) {
    if (!input.resources.providerOptions || typeof input.resources.providerOptions !== "object" || Array.isArray(input.resources.providerOptions)) {
      throw new Error("Tangle resource providerOptions must be a JSON object");
    }
    assertBoundedJson(input.resources.providerOptions, "Tangle create resources.providerOptions");
    if (Object.keys(input.resources.providerOptions).length > 0) {
      throw new Error("Tangle resource providerOptions are not supported");
    }
  }
  assertMappedSecretNames(input);
}

/** Preserve legacy stored selections while canonical declarations travel separately. */
export function assertMappedSecretNames(options: { secrets?: unknown; env?: Record<string, string> }): void {
  const { secrets, env } = options;
  if (secrets === undefined || secrets === "all") return;
  if (!Array.isArray(secrets) || secrets.length > MAX_ARRAY_LENGTH) throw new Error("Tangle secrets require bounded explicit stored selection");
  const selected = new Map<string, string>();
  for (const entry of secrets) {
    const name = typeof entry === "string" ? entry : entry?.name;
    boundedIdentifier(name, "Tangle stored-secret name");
    if (typeof entry !== "string" && (!entry || Object.hasOwn(env ?? {}, name) || ("host" in entry
      ? Object.keys(entry).some((key) => !["name", "host", "header"].includes(key)) ||
        typeof entry.host !== "string" || entry.host.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(entry.host) ||
        (entry.header !== undefined && (typeof entry.header !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(entry.header)))
      : Object.keys(entry).some((key) => !["name", "exposeInBox"].includes(key)) || entry.exposeInBox !== true)))
      throw new Error("Invalid or shadowed Tangle secret selection");
    const identity = sandboxSecretBindingIdentity(entry);
    if (selected.has(name) && selected.get(name) !== identity) throw new Error("Conflicting Tangle stored-secret selection");
    selected.set(name, identity);
  }
}

/** A lifetime field the Sandbox create accepts: whole, positive, safe seconds, or a refusal naming the field. */
function wholeSecondsOf(value: number | undefined, field: "maxLifetimeMs" | "idleTimeoutMs" | "deleteAfterStoppedMs"): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1_000 || value % 1_000 !== 0) {
    throw new Error(`Tangle create ${field} must be a positive whole number of seconds`);
  }
  return value / 1_000;
}

export function assertCreateInputShape(
  input: CreateAgentEnvironmentInput,
  parsedWorkspace?: WorkspaceRequest,
): WorkspaceRequest | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Tangle create input must be an object");
  }
  const keys = new Set(Object.keys(input));
  for (const key of [
    "profile",
    "backend",
    "workspace",
    "resources",
    "env",
    "secrets",
    "egress",
    "billingOwner",
    "maxLifetimeMs",
    "idleTimeoutMs",
    "deleteAfterStoppedMs",
    "retain",
    "metadata",
    "name",
    "idempotencyKey",
    "signal",
    "providerOptions",
    "runtimeAttachments",
    "proxySecrets",
  ]) keys.delete(key);
  if (keys.size > 0) throw new Error("Tangle create input contains unsupported fields");
  if (input.runtimeAttachments !== undefined) {
    tangleRuntimeAttachments(input.runtimeAttachments, typeof input.profile === "object" ? input.profile : undefined);
  }
  if (typeof input.profile === "string") {
    boundedIdentifier(input.profile, "Tangle profile reference");
  } else {
    if (!input.profile || typeof input.profile !== "object" || Array.isArray(input.profile)) {
      throw new Error("Tangle profile must be an object or bounded reference");
    }
    assertBoundedJson(input.profile, "Tangle create profile", PROFILE_AT_ROOT);
  }
  if (input.resources !== undefined) {
    if (!input.resources || typeof input.resources !== "object" || Array.isArray(input.resources)) {
      throw new Error("Tangle resources must be an object");
    }
    const resourceKeys = new Set(Object.keys(input.resources));
    for (const key of ["cpu", "memoryMb", "diskMb", "gpu", "providerOptions"]) resourceKeys.delete(key);
    if (resourceKeys.size > 0) throw new Error("Tangle resources contain unsupported fields");
  }
  const retain = input.retain;
  if (retain !== undefined && (!retain || typeof retain !== "object" ||
    Object.keys(retain).some(key => key !== "paths") || !Array.isArray(retain.paths) ||
    retain.paths.length > MAX_ARRAY_LENGTH || retain.paths.some(path => typeof path !== "string" || !path || path.length > 4096 || path.includes("\0"))))
    throw new Error("Tangle retain must contain bounded paths");
  if (input.workspace === undefined) return undefined;
  const workspace = parsedWorkspace ?? WorkspaceRequestSchema.parse(input.workspace);
  workspaceCwdPathForBase(workspace.cwd, "repository", "Tangle");
  return workspace;
}

export function assertMappedCreateOptions(options: TangleCreateSandboxOptions, input?: CreateAgentEnvironmentInput): void {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("Tangle mapped create options must be an object");
  }
  assertBoundedJson(options, "Tangle mapped create options", PROFILE_AT_BACKEND_PROFILE);
  if (input?.deleteAfterStoppedMs !== undefined && options.deleteAfterStoppedSeconds !== wholeSecondsOf(input.deleteAfterStoppedMs, "deleteAfterStoppedMs"))
    throw new Error("Tangle mapped create options must preserve requested deleteAfterStoppedMs");
  const runtime = input === undefined ? undefined : createRuntimeFromInput(input);
  if (runtime !== undefined && options.runtime !== runtime) {
    throw new Error("Tangle mapped create options must preserve the requested providerOptions.runtime");
  }
  if (input?.retain !== undefined && canonicalCandidateDigest(options.retain ?? null) !== canonicalCandidateDigest(input.retain))
    throw new Error("Tangle mapped create options must preserve requested retain");
  if (options.backend?.model?.cliAuth !== undefined) {
    if (options.backend.type === undefined) {
      throw new Error("Tangle mapped native credentials require the selected backend type");
    }
    assertCliAuthReferenceSupported(options.backend.type, options.backend.model);
    if (options.backend.profile === undefined || profileCredentialSource(options.backend.profile) !== "subscription") {
      throw new Error("Tangle mapped native credentials require subscription intent in the exact profile");
    }
    if (options.backend.profile?.harness !== undefined && options.backend.profile.harness !== options.backend.type) {
      throw new Error("Tangle mapped native credentials must use the exact profile harness");
    }
    const selectedSecret = options.backend.model.cliAuth.secretEnv;
    if (options.secrets !== "all" && !(Array.isArray(options.secrets) && options.secrets.some((entry) => (typeof entry === "string" ? entry : entry.name) === selectedSecret)) &&
        !options.proxySecrets?.some((binding) => binding.envName === selectedSecret || binding.secretRef.key === selectedSecret)) throw new Error("Tangle mapped native credential must retain its stored selection");
    if (Object.hasOwn(options.env ?? {}, selectedSecret)) {
      throw new Error("Tangle mapped native credential cannot shadow a stored secret with inline environment data");
    }
  }
  if (options.backend?.runtimeAttachments !== undefined) {
    tangleRuntimeAttachments(options.backend.runtimeAttachments, options.backend.profile);
  }
  if (Object.hasOwn(options, "modelSendBudget")) {
    throw new Error("A Tangle mapper cannot issue a model send authorization");
  }
  if (Object.hasOwn(options, "providerOptions")) {
    throw new Error("Tangle mapped create providerOptions are not supported");
  }
  if (options.name !== undefined) {
    boundedString(options.name, "Tangle mapped environment name");
    if (!options.name) throw new Error("Tangle mapped environment name cannot be empty");
  }
  if (options.idempotencyKey !== undefined) boundedIdentifier(options.idempotencyKey, "Tangle mapped idempotency key");
  if (options.billingOwnerId !== undefined) boundedIdentifier(options.billingOwnerId, "Tangle mapped billing owner");
  if (options.egressPolicy !== undefined) {
    if (!options.egressPolicy || typeof options.egressPolicy !== "object" || Array.isArray(options.egressPolicy)) {
      throw new Error("Tangle mapped egress policy must be an object");
    }
    if (!["open", "strict", "blocked"].includes(options.egressPolicy.mode)) {
      throw new Error("Tangle mapped egress policy mode is invalid");
    }
    if (options.egressPolicy.mode !== "strict" && options.egressPolicy.allowDomains !== undefined) {
      throw new Error("Tangle mapped egress policy allows domains only in strict mode");
    }
    // The default path is schema-checked, so this gate holds a custom mapper to the same shape.
    // A malformed or padded host reaches the platform, matches nothing, and leaves the caller
    // believing an allowlist is in force that is not.
    if (
      options.egressPolicy.allowDomains !== undefined &&
      !AgentEnvironmentEgressAllowDomainSchema.array().max(MAX_ARRAY_LENGTH).safeParse(options.egressPolicy.allowDomains).success
    ) {
      throw new Error("Tangle mapped egress allowed domain is invalid");
    }
  }
  if (options.env !== undefined) assertStringRecord(options.env, "Tangle mapped");
  assertMappedSecretNames(options);
}

function inlineAgentProfile(profile: AgentProfileRef): Exclude<AgentProfileRef, string> {
  if (typeof profile === "string") {
    throw new Error("Tangle provider requires an inline AgentProfile, not a profile reference");
  }
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    throw new Error("Tangle inline AgentProfile must be an object");
  }
  assertBoundedJson(profile, "Tangle inline AgentProfile", PROFILE_AT_ROOT);
  return profile;
}

function assertBoundedRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  assertBoundedJson(value, label);
}

function assertStringRecord(value: Record<string, string>, label: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} environment must be a JSON object`);
  }
  if (Object.keys(value).length > MAX_MAP_ENTRIES) {
    throw new Error(`${label} environment has too many variables`);
  }
  for (const [key, entry] of Object.entries(value)) {
    boundedIdentifier(key, `${label} environment variable name`);
    boundedString(entry, `${label} environment variable value`);
  }
}
