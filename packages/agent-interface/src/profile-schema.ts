import { AgentFileOutputPolicySchema } from "./profile-file-output.js";
import { agentOutputSchema } from "./profile-output-schema.js";
import { agentCandidateSecretRefSchema } from "./agent-candidate-schema-common.js";
import { z } from "zod";
import { CONTRACT_MAX_ARRAY_LENGTH, isBoundedJsonMaterial } from "./contract-limits.js";

import { ownPropertyRecordSchema } from "./own-property-record.js";
import { ProxySecretsSchema } from "./proxy-secrets.js";
import { agentProfileKnowledgeRefsSchema } from "./profile-knowledge.js";
export {
  agentProfileKnowledgeRefSchema,
  agentProfileKnowledgeRefsSchema,
} from "./profile-knowledge.js";
import {
  AGENT_PROFILE_PRIVILEGES,
  REASONING_EFFORTS,
  TRAINED_MODEL_PREFIX,
  trainedModelIdForArtifact,
  type AgentProfile,
  type AgentWorkspaceSelection,
  type AgentProfileSeat,
  type AgentProfileMetadata,
  type AgentProfileTraining,
  type AgentTrainingReceipt,
  type AgentTrainingTask,
  type AgentProfileConfigValue,
  type AgentProfileMcpServer,
  type AgentProfilePrompt,
} from "./agent-profile.js";
import type { AgentProfileDiff } from "./profile-diff.js";
import {
  canonicalCandidateDigest,
  sha256DigestSchema,
  environmentNameSchema,
  headerNameSchema,
  isSafeExecutable,
  isSafeRelativePath,
  isWellFormedUnicode,
  looksLikeCredential,
} from "./agent-candidate-schema-common.js";
import { harnessTypeSchema, recordedHarnessTypeSchema } from "./harness.js";
import { AgentProfileValueError, assertAgentProfileValue, canonicalAgentProfileJson } from "./agent-profile-canonical.js";
import {
  harnessHonorsEffort,
  harnessHonorsModel,
  harnessModelSupport,
  harnessReasoningEfforts,
  harnessSystemPromptIntents,
  resolveModelProvider,
} from "./harness-capabilities.js";
import { profileKbNamesModel } from "./profile-kb/index.js";
import {
  SANDBOX_SIZE_PRESET_NAMES,
  type SandboxSizePreset,
} from "./sandbox-size.js";

const profileOpaqueValueSchema = z.unknown().transform((value, context) => {
  if (value === undefined || isBoundedJsonMaterial(value, { dataPropertiesOnly: true, content: true })) return structuredClone(value);
  try { assertAgentProfileValue(value, []); } catch (error) {
    if (!(error instanceof AgentProfileValueError)) throw error;
    context.addIssue({ code: "custom", path: [...error.path], message: error.message });
    return z.NEVER;
  }
  context.addIssue({ code: "custom", message: "profile metadata exceeds contract bounds or is not portable JSON" });
  return z.NEVER;
});
export const agentProfilePermissionValueSchema = z.enum([
  "allow",
  "deny",
  "ask",
]);

export const agentProfilePermissionSchema = z.union([
  agentProfilePermissionValueSchema,
  ownPropertyRecordSchema(agentProfilePermissionValueSchema),
]);

// Mirrors the canonical AgentProfileResourceRef (inline | github), kind-discriminated.
export const agentProfileResourceRefSchema = z.union([
  z.strictObject({
    kind: z.literal("inline"),
    name: z.string(),
    content: z.string(),
  }),
  z.strictObject({
    kind: z.literal("github"),
    repository: z.string().optional(),
    path: z.string(),
    ref: z.string().optional(),
    name: z.string().optional(),
  }),
]);

export const agentProfileFileMountSchema = z.strictObject({
  path: z.string(),
  resource: agentProfileResourceRefSchema,
  executable: z.boolean().optional(),
});

export const agentProfileResourcesSchema = z.strictObject({
  knowledge: agentProfileKnowledgeRefsSchema.optional(),
  files: z.array(agentProfileFileMountSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  tools: z.array(agentProfileResourceRefSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  skills: z.array(agentProfileResourceRefSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  agents: z.array(agentProfileResourceRefSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  commands: z.array(agentProfileResourceRefSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  instructions: z
    .union([z.string(), agentProfileResourceRefSchema])
    .optional(),
  failOnError: z.boolean().optional(),
});

export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);

/**
 * Enforce the token ceilings that live together: each single ceiling must not
 * exceed the total. It fails loud on a violation and never clamps a value.
 * `reasoningEffort` is a separate quality dial and is not a bound here.
 */
export function enforceModelTokenBounds(
  hints: {
    maxVisibleOutputTokens?: number;
    maxReasoningTokens?: number;
    maxTotalOutputTokens?: number;
  },
  context: z.RefinementCtx,
): void {
  const { maxVisibleOutputTokens, maxReasoningTokens, maxTotalOutputTokens } =
    hints;
  if (maxTotalOutputTokens === undefined) return;
  if (
    maxVisibleOutputTokens !== undefined &&
    maxVisibleOutputTokens > maxTotalOutputTokens
  ) {
    context.addIssue({
      code: "custom",
      path: ["maxVisibleOutputTokens"],
      message: "maxVisibleOutputTokens must not exceed maxTotalOutputTokens",
    });
  }
  if (
    maxReasoningTokens !== undefined &&
    maxReasoningTokens > maxTotalOutputTokens
  ) {
    context.addIssue({
      code: "custom",
      path: ["maxReasoningTokens"],
      message: "maxReasoningTokens must not exceed maxTotalOutputTokens",
    });
  }
}

// Base shape without cross-field checks, so candidate derivations may still
// call `.omit`/`.extend`; zod refuses those on a schema that carries a refinement.
export const agentProfileModelHintsBaseSchema = z.strictObject({
  default: z.string().optional(),
  small: z.string().optional(),
  provider: z.string().optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  maxVisibleOutputTokens: z.number().int().positive().optional(),
  maxReasoningTokens: z.number().int().positive().optional(),
  maxTotalOutputTokens: z.number().int().positive().optional(),
  metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
});

export const agentProfileModelHintsSchema =
  agentProfileModelHintsBaseSchema.superRefine(enforceModelTokenBounds);

/** Ordered account selection policy, without credentials or ambient model defaults. */
export const agentProfileSeatSchema = z.strictObject({
  harness: harnessTypeSchema,
  provider: z.string().regex(/^[a-z][a-z0-9-]*$/),
  model: z.string().min(1).refine((value) => value.trim() === value, "model must be canonical"),
  reasoningEffort: reasoningEffortSchema.optional(),
  credentialSource: z.enum(["router", "api-key", "subscription", "managed"]).optional(),
  selector: z.union([
    z.strictObject({ kind: z.literal("all-eligible") }),
    z.strictObject({ kind: z.literal("seat"), id: z.string().min(1).refine((value) => value.trim() === value, "seat id must be canonical") }),
  ]),
  tools: ownPropertyRecordSchema(z.boolean()).optional(),
  permissions: ownPropertyRecordSchema(agentProfilePermissionSchema).optional(),
}) satisfies z.ZodType<AgentProfileSeat>;

/**
 * Replacement and addition are separate, independently optional fields, and the
 * pair is admitted on purpose: the effective prompt is `systemPrompt` followed
 * by `appendSystemPrompt`. No cross-field refinement rejects the combination,
 * because {@link mergeAgentProfiles} can produce it from two valid profiles.
 */
export const agentProfilePromptSchema = z.strictObject({
  systemPrompt: z.string().optional(),
  appendSystemPrompt: z.string().optional(),
  instructions: z.array(z.string()).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
});

const controlCharacterPattern = /[\u0000-\u001f\u007f]/;
const secretCapableNamePattern =
  /(?:^|[_-])(?:api[_-]?key|access[_-]?key|private[_-]?key|token|secret|password|credentials?|authorization|cookie|database[_-]?url|dsn|pat)(?:[_-]|$)/i;

/** Return true when a public config name denotes credential material. */
export function isCredentialBearingProfileConfigName(name: string): boolean {
  return secretCapableNamePattern.test(name);
}

const publicProfileConfigStringSchema = z
  .string()
  .refine(
    (value) =>
      isWellFormedUnicode(value) &&
      !controlCharacterPattern.test(value) &&
      !looksLikeCredential(value),
    "public profile config cannot carry credential-like material",
  );


export const agentProfilePublicConfigValueSchema = z.strictObject({
  kind: z.literal("public"),
  value: publicProfileConfigStringSchema,
});

export const agentProfileSecretRefSchema = agentCandidateSecretRefSchema;

export const agentProfileConfigValueSchema = z.discriminatedUnion("kind", [
  agentProfilePublicConfigValueSchema,
  agentProfileSecretRefSchema,
]) satisfies z.ZodType<AgentProfileConfigValue>;

function profileConfigRecordSchema(keySchema: z.ZodString) {
  return ownPropertyRecordSchema(agentProfileConfigValueSchema).superRefine(
    (record, context) => {
      for (const [name, value] of Object.entries(record)) {
        const keyResult = keySchema.safeParse(name);
        if (!keyResult.success) {
          context.addIssue({
            code: "custom",
            path: [name],
            message: "profile config key is invalid for this field",
          });
        }
        if (
          value.kind === "public" &&
          isCredentialBearingProfileConfigName(name)
        ) {
          context.addIssue({
            code: "custom",
            path: [name],
            message: "credential-bearing config names require a secret-ref",
          });
        }
      }
    },
  );
}

export const agentProfileEnvironmentSchema = profileConfigRecordSchema(
  environmentNameSchema,
);

export const agentProfileHeaderSchema = profileConfigRecordSchema(
  headerNameSchema,
);

export const agentSubagentProfileSchema = z.strictObject({
  description: z.string().optional(),
  prompt: z.string().optional(),
  model: z.string().optional(),
  tools: ownPropertyRecordSchema(z.boolean()).optional(),
  permissions: ownPropertyRecordSchema(agentProfilePermissionSchema).optional(),
  maxSteps: z.number().optional(),
  metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
});

export const agentProfileHookCommandSchema = z.strictObject({
  command: z.string(),
  timeoutMs: z.number().positive().optional(),
  blocking: z.boolean().optional(),
  matcher: z.string().optional(),
  env: agentProfileEnvironmentSchema.optional(),
});

export const agentProfileModeSchema = z.strictObject({
  description: z.string().optional(),
  model: z.string().optional(),
  prompt: z.string().optional(),
  tools: ownPropertyRecordSchema(z.boolean()).optional(),
  permissions: ownPropertyRecordSchema(agentProfilePermissionSchema).optional(),
  metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
});

export const agentProfileConfidentialSchema = z.strictObject({
  tee: z.string().optional(),
  attestationNonce: z.string().optional(),
  sealed: z.boolean().optional(),
  attestationRefresh: z.boolean().optional(),
});

const nonBlankMcpValueSchema = z
  .string()
  .refine((value) => value.trim().length > 0, "value cannot be blank");

const remoteMcpUrlSchema = nonBlankMcpValueSchema.refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}, "remote MCP url must be an absolute HTTP(S) URL").refine(
  (value) => !looksLikeCredential(value),
  "remote MCP url cannot contain credentials or credential-named query parameters",
);

const agentProfileLocalMcpServerSchema = z.strictObject({
  transport: z.literal("stdio").optional(),
  command: nonBlankMcpValueSchema.refine(
    isSafeExecutable,
    "local MCP command must be a canonical public executable",
  ),
  args: z.array(agentProfileConfigValueSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
  env: agentProfileEnvironmentSchema.optional(),
  cwd: z
    .string()
    .refine(
      (value) => isSafeRelativePath(value, true),
      "local MCP cwd must be a canonical workspace-relative path",
    )
    .optional(),
  url: z.undefined().optional(),
  headers: z.undefined().optional(),
  enabled: z.literal(true).optional(),
  metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
});

const agentProfileRemoteMcpServerSchema = z.strictObject({
  transport: z.enum(["sse", "http"]).optional(),
  command: z.undefined().optional(),
  args: z.undefined().optional(),
  env: z.undefined().optional(),
  cwd: z.undefined().optional(),
  url: remoteMcpUrlSchema,
  headers: agentProfileHeaderSchema.optional(),
  enabled: z.literal(true).optional(),
  metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
});

const agentProfileDisabledMcpServerSchema = z.strictObject({
  enabled: z.literal(false),
  transport: z.undefined().optional(),
  command: z.undefined().optional(),
  args: z.undefined().optional(),
  env: z.undefined().optional(),
  cwd: z.undefined().optional(),
  url: z.undefined().optional(),
  headers: z.undefined().optional(),
  metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
});

export const agentProfileMcpServerSchema: z.ZodType<AgentProfileMcpServer> =
  z.union([
    agentProfileLocalMcpServerSchema,
    agentProfileRemoteMcpServerSchema,
    agentProfileDisabledMcpServerSchema,
  ]);

export const agentProfileConnectionSchema = z.strictObject({
  connectionId: z.string().min(1),
  capabilities: z.array(z.string().min(1)).max(CONTRACT_MAX_ARRAY_LENGTH).min(1),
  alias: z.string().min(1).optional(),
});

const removeListSchema = z.union([z.literal(true), z.array(z.string().min(1)).max(CONTRACT_MAX_ARRAY_LENGTH)]);

export const agentProfilePromptRemovalSchema = z.strictObject({
  systemPrompt: z.literal(true).optional(),
  appendSystemPrompt: z.literal(true).optional(),
  instructions: removeListSchema.optional(),
});

export const agentProfileResourceRemovalSchema = z.strictObject({
  knowledge: removeListSchema.optional(),
  files: removeListSchema.optional(),
  tools: removeListSchema.optional(),
  skills: removeListSchema.optional(),
  agents: removeListSchema.optional(),
  commands: removeListSchema.optional(),
  instructions: z.literal(true).optional(),
  failOnError: z.literal(true).optional(),
});

export const agentProfileDiffRemovalSchema = z.strictObject({
  outputFile: z.literal(true).optional(),
  outputSchema: z.literal(true).optional(),
  outputText: z.literal(true).optional(),
  identity: z.literal(true).optional(),
  tags: removeListSchema.optional(),
  prompt: z
    .union([z.literal(true), agentProfilePromptRemovalSchema])
    .optional(),
  model: removeListSchema.optional(),
  harness: z.literal(true).optional(),
  seats: z.literal(true).optional(),
  workspace: z.literal(true).optional(),
  privilege: z.literal(true).optional(),
  proxySecrets: z.literal(true).optional(),
  permissions: removeListSchema.optional(),
  tools: removeListSchema.optional(),
  mcp: removeListSchema.optional(),
  connections: removeListSchema.optional(),
  subagents: removeListSchema.optional(),
  resources: z
    .union([z.literal(true), agentProfileResourceRemovalSchema])
    .optional(),
  hooks: removeListSchema.optional(),
  modes: removeListSchema.optional(),
  confidential: z.literal(true).optional(),
  metadata: removeListSchema.optional(),
  extensions: removeListSchema.optional(),
});

const trainingIdentitySchema = z.string().min(1).max(500).refine(
  (value) => value.trim() === value && isWellFormedUnicode(value) &&
    !controlCharacterPattern.test(value) && !looksLikeCredential(value),
  "training identity must be canonical public text",
);

export const agentTrainingTaskSchema = z.strictObject({
  benchmark: trainingIdentitySchema,
  task: trainingIdentitySchema,
  contentDigest: sha256DigestSchema,
}) satisfies z.ZodType<AgentTrainingTask>;

/** The same order is used by dataset ingestion, receipt admission and holdout checks. */
export function agentTrainingTaskKey(task: AgentTrainingTask): string {
  return JSON.stringify([task.benchmark, task.task, task.contentDigest]);
}

export const agentTrainingDatasetIdentitySchema = z.strictObject({
  digest: sha256DigestSchema,
  taskSetDigest: sha256DigestSchema,
  tasks: z.array(agentTrainingTaskSchema).min(1).max(10_000),
}).superRefine((dataset, context) => {
  const keys = dataset.tasks.map(agentTrainingTaskKey);
  if (keys.some((key, index) => index > 0 && key <= keys[index - 1]!)) {
    context.addIssue({ code: "custom", path: ["tasks"], message: "training tasks must be sorted and unique" });
  }
  if (canonicalCandidateDigest(dataset.tasks) !== dataset.taskSetDigest) {
    context.addIssue({ code: "custom", path: ["taskSetDigest"], message: "training task inventory digest mismatch" });
  }
});

export const agentTrainingParametersSchema = ownPropertyRecordSchema(
  z.union([z.string().max(2_048).pipe(publicProfileConfigStringSchema), z.number().finite(), z.boolean(), z.null()]),
  { maxEntries: 100 },
).superRefine((parameters, context) => {
  for (const name of Object.keys(parameters)) {
    if (!trainingIdentitySchema.safeParse(name).success || isCredentialBearingProfileConfigName(name)) {
      context.addIssue({ code: "custom", path: [name], message: "training parameter name must be public and non-credential" });
    }
  }
});

export const agentTrainingReceiptSchema = z.strictObject({
  version: z.literal(1),
  dataset: agentTrainingDatasetIdentitySchema,
  parentProfileDigest: sha256DigestSchema,
  parentReceiptDigest: sha256DigestSchema.nullable(),
  executionRef: sha256DigestSchema,
  trainer: z.strictObject({
    mode: z.enum(["command", "managed"]),
    id: trainingIdentitySchema,
    revision: sha256DigestSchema,
    parameters: agentTrainingParametersSchema,
  }),
  checkpoint: z.strictObject({
    artifactDigest: sha256DigestSchema,
    artifactBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    routerModelId: trainingIdentitySchema,
    servingDigest: sha256DigestSchema,
  }),
}).superRefine((receipt, context) => {
  if (receipt.checkpoint.routerModelId !== trainedModelIdForArtifact(receipt.checkpoint.artifactDigest)) {
    context.addIssue({ code: "custom", path: ["checkpoint", "routerModelId"], message: "trained Router model must be artifact-addressed" });
  }
}) satisfies z.ZodType<AgentTrainingReceipt>;

export const agentProfileTrainingSchema = z.strictObject({
  receipt: agentTrainingReceiptSchema,
  ancestors: z.array(agentTrainingReceiptSchema).max(8),
}).superRefine((training, context) => {
  const chain = [training.receipt, ...training.ancestors];
  const digests = chain.map(canonicalCandidateDigest);
  if (new Set(digests).size !== digests.length) {
    context.addIssue({ code: "custom", message: "training receipt ancestry must not repeat" });
  }
  for (let index = 0; index < chain.length; index++) {
    if (chain[index]!.parentReceiptDigest !== (digests[index + 1] ?? null)) {
      context.addIssue({ code: "custom", message: "training receipt ancestry is incomplete or has been altered" });
    }
  }
}) satisfies z.ZodType<AgentProfileTraining>;

export const agentProfileMetadataSchema: z.ZodType<AgentProfileMetadata> =
  ownPropertyRecordSchema(z.unknown(), {
    prepareValue: (key, value) => {
      if (key === "training") return value;
      if (value === undefined || isBoundedJsonMaterial(value, { dataPropertiesOnly: true, content: true })) return structuredClone(value);
      assertAgentProfileValue(value, [key]);
      return z.NEVER;
    },
  }).superRefine((metadata, context) => {
    if (!Object.hasOwn(metadata, "training")) return;
    const result = agentProfileTrainingSchema.safeParse(metadata.training);
    if (result.success) metadata.training = result.data;
    else {
      delete metadata.training;
      for (const issue of result.error.issues) {
        context.addIssue({ code: "custom", path: ["training", ...issue.path], message: issue.message, continue: false });
      }
    }
  });

/**
 * The complete provider-neutral agent profile schema — the runtime validator for
 * the canonical {@link AgentProfile} TS contract. Kept structurally in lock-step
 * with that interface by the compile-time guard at the bottom of this file.
 */
export const namedWorkspaceNameSchema = z.string().min(1).max(63).regex(/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
export const namedWorkspaceSelectionSchema = z.strictObject({
  name: namedWorkspaceNameSchema,
}) satisfies z.ZodType<AgentWorkspaceSelection>;

export const agentProfilePrivilegeSchema = z.enum(AGENT_PROFILE_PRIVILEGES);

export const recordedAgentProfileSchema = z
  .strictObject({
    outputFile: AgentFileOutputPolicySchema.optional(),
    outputSchema: agentOutputSchema.optional(),
    outputText: z.literal(true).optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    version: z.string().optional(),
    tags: z.array(z.string()).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
    prompt: agentProfilePromptSchema.optional(),
    model: agentProfileModelHintsSchema.optional(),
    harness: recordedHarnessTypeSchema.optional(),
    seats: z.array(agentProfileSeatSchema.extend({ harness: recordedHarnessTypeSchema })).max(CONTRACT_MAX_ARRAY_LENGTH).nonempty().optional(),
    workspace: namedWorkspaceSelectionSchema.optional(),
    privilege: agentProfilePrivilegeSchema.optional(),
    proxySecrets: ProxySecretsSchema.optional(),
    permissions: ownPropertyRecordSchema(agentProfilePermissionSchema).optional(),
    tools: ownPropertyRecordSchema(z.boolean()).optional(),
    mcp: ownPropertyRecordSchema(agentProfileMcpServerSchema).optional(),
    connections: z.array(agentProfileConnectionSchema).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
    subagents: ownPropertyRecordSchema(agentSubagentProfileSchema).optional(),
    resources: agentProfileResourcesSchema.optional(),
    hooks: ownPropertyRecordSchema(
      z.array(agentProfileHookCommandSchema).max(CONTRACT_MAX_ARRAY_LENGTH),
    ).optional(),
    modes: ownPropertyRecordSchema(agentProfileModeSchema).optional(),
    confidential: agentProfileConfidentialSchema.optional(),
    metadata: agentProfileMetadataSchema.optional(),
    extensions: ownPropertyRecordSchema(
      z.union([ownPropertyRecordSchema(profileOpaqueValueSchema), z.undefined()]),
    ).optional(),
  })
  .superRefine((profile, context) => {
    if (
      [profile.outputFile, profile.outputSchema, profile.outputText]
        .filter((policy) => policy !== undefined).length > 1
    ) {
      context.addIssue({
        code: "custom",
        path: [profile.outputText ? "outputText" : "outputSchema"],
        message: "Select one output policy (final text, native structured output or retained file)",
      });
    }
    validateNestedRecordKeys(profile, context, [], new Set<object>());
    if (profile.seats?.length) {
      const first = profile.seats[0]!, source = profile.model?.metadata?.credentialSource ?? "router";
      if (first.harness !== profile.harness || first.provider !== profile.model?.provider ||
          first.model !== profile.model?.default) {
        context.addIssue({ code: "custom", path: ["seats", 0], message: "first seat must match profile harness, model.provider, and model.default" });
      }
      if (first.reasoningEffort !== undefined && first.reasoningEffort !== profile.model?.reasoningEffort) {
        context.addIssue({ code: "custom", path: ["seats", 0, "reasoningEffort"], message: "first seat reasoningEffort must match profile model.reasoningEffort" });
      }
      // `managed` is the deprecated spelling of `router`: an authored profile may still carry
      // either, and the two agree wherever the default would apply (#440).
      const spell = (value: unknown): unknown => (value === "managed" ? "router" : value);
      if ((first.credentialSource ?? source) !== source && spell(first.credentialSource) !== spell(source)) {
        context.addIssue({ code: "custom", path: ["seats", 0, "credentialSource"], message: "first seat credentialSource must match profile model.metadata.credentialSource" });
      }
      if (first.tools !== undefined &&
          canonicalAgentProfileJson(first.tools) !== canonicalAgentProfileJson(profile.tools)) {
        context.addIssue({ code: "custom", path: ["seats", 0, "tools"], message: "first seat tools must match profile tools" });
      }
      if (first.permissions !== undefined &&
          canonicalAgentProfileJson(first.permissions) !== canonicalAgentProfileJson(profile.permissions)) {
        context.addIssue({ code: "custom", path: ["seats", 0, "permissions"], message: "first seat permissions must match profile permissions" });
      }
      for (const [index, seat] of profile.seats.entries()) {
        // The model's own provider (prefix or bare-id family), a spelling the knowledge base lists (`zai-coding-plan/glm-5.3`,
        // keyless `opencode/glm-5.3-flash-free`), or any provider for a model outside every family (`opencode/big-pickle`).
        const owner = resolveModelProvider(seat.model);
        if (owner !== null && owner !== seat.provider && !profileKbNamesModel(`${seat.provider}/${seat.model}`)) {
          context.addIssue({ code: "custom", path: ["seats", index, "provider"], message: "seat provider must match the model provider" });
        }
        // Retired seats keep their authored identity. Only live harnesses have current model capabilities.
        const live = harnessTypeSchema.safeParse(seat.harness);
        if (!live.success) continue;
        if (!harnessHonorsModel(live.data)) {
          context.addIssue({ code: "custom", path: ["seats", index, "harness"], message: "seat harness does not honor an exact model choice" });
        }
        const effort = seat.reasoningEffort ?? profile.model?.reasoningEffort;
        const support = harnessModelSupport(live.data, seat.model, { reasoningEffort: effort });
        if (!support.supported) {
          context.addIssue({ code: "custom", path: ["seats", index, "model"], message: support.message });
        }
        if (effort !== undefined && (!harnessHonorsEffort(live.data) ||
            !harnessReasoningEfforts(live.data).includes(effort))) {
          context.addIssue({ code: "custom", path: ["seats", index, "reasoningEffort"], message: "seat harness cannot honor the stage reasoning effort" });
        }
        const prompt = harnessSystemPromptIntents(live.data);
        if (profile.prompt?.systemPrompt !== undefined && !prompt.replace) {
          context.addIssue({ code: "custom", path: ["seats", index, "harness"], message: "seat harness cannot replace the system prompt" });
        }
        if (profile.prompt?.appendSystemPrompt !== undefined && !prompt.append) {
          context.addIssue({ code: "custom", path: ["seats", index, "harness"], message: "seat harness cannot append the system prompt" });
        }
      }
    }
    const training = agentProfileTrainingSchema.safeParse(profile.metadata?.training);
    if (profile.model?.default?.startsWith(TRAINED_MODEL_PREFIX) && !training.success) {
      context.addIssue({ code: "custom", path: ["metadata", "training"], message: "trained model requires a checkpoint receipt" });
    }
    const auxiliaryModels = [
      profile.model?.small,
      ...Object.values(profile.subagents ?? {}).map((agent) => agent.model),
      ...Object.values(profile.modes ?? {}).map((mode) => mode.model),
    ];
    if (auxiliaryModels.some((model) => model?.startsWith(TRAINED_MODEL_PREFIX) &&
      (!training.success || model !== training.data.receipt.checkpoint.routerModelId))) {
      context.addIssue({ code: "custom", message: "trained auxiliary models require the same receipted checkpoint" });
    }
    if (training.success && profile.model?.default !== training.data.receipt.checkpoint.routerModelId) {
      context.addIssue({ code: "custom", path: ["model", "default"], message: "trained profile model must equal the receipt's Router model" });
    }
  });

export type RecordedAgentProfile = z.infer<typeof recordedAgentProfileSchema>;

/** Intake for new profiles excludes retired identities, including alternate seats. */
export const agentProfileSchema = recordedAgentProfileSchema.safeExtend({
  harness: harnessTypeSchema.optional(),
  seats: z.array(agentProfileSeatSchema).max(CONTRACT_MAX_ARRAY_LENGTH).nonempty().optional(),
});

const encodedRecordKeyPattern = "^u(?:[0-9a-f]{4})*$";

function isEncodedRecordKeyPropertyNames(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const propertyNames = value as Record<string, unknown>;
  return (
    propertyNames.type === "string" &&
    propertyNames.pattern === encodedRecordKeyPattern
  );
}

function removeModelInputSchemaArtifacts(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(removeModelInputSchemaArtifacts);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "$schema") {
      continue;
    }
    if (key === "propertyNames" && isEncodedRecordKeyPropertyNames(entry)) {
      continue;
    }
    result[key] = removeModelInputSchemaArtifacts(entry);
  }
  return result;
}

/**
 * Model-facing JSON Schema for an authored {@link AgentProfile}.
 *
 * This is generated from {@link agentProfileSchema}'s input contract rather
 * than restating the profile shape. Zod sees encoded record keys at its
 * preprocessing boundary, so the generated `propertyNames` constraints for
 * that internal encoding are removed before exposing the schema to callers.
 * The root dialect declaration is also omitted because tool APIs embed this
 * value as a subschema rather than serving it as a standalone document.
 * Runtime admission remains the canonical Zod validator above.
 */
export const agentProfileJsonSchema = removeModelInputSchemaArtifacts(
  z.toJSONSchema(agentProfileSchema, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
  }),
) as z.core.JSONSchema.JSONSchema;

function validateNestedRecordKeys(
  value: unknown,
  context: z.RefinementCtx,
  path: PropertyKey[],
  seen: Set<object>,
): void {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  for (const [key, entry] of Object.entries(value)) {
    if (!isWellFormedUnicode(key)) {
      context.addIssue({
        code: "custom",
        path: [...path, key],
        message: "record keys must contain valid Unicode",
      });
    }
    validateNestedRecordKeys(entry, context, [...path, key], seen);
  }
}

export const agentProfileDiffSchema: z.ZodType<AgentProfileDiff> = z.strictObject(
  {
    kind: z.literal("agent-profile-diff"),
    id: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    description: z.string().optional(),
    rationale: z.string().optional(),
    source: z
      .strictObject({
        kind: z.enum([
          "trace",
          "frontier-author",
          "human",
          "optimizer",
          "compound",
        ]),
        artifacts: z.array(z.string().min(1)).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
        notes: z.array(z.string()).max(CONTRACT_MAX_ARRAY_LENGTH).optional(),
      })
      .optional(),
    set: agentProfileSchema.optional(),
    remove: agentProfileDiffRemovalSchema.optional(),
    metadata: ownPropertyRecordSchema(profileOpaqueValueSchema).optional(),
  },
);

// ── Compile-time drift guard ──────────────────────────────────────────────────
// The Zod schema and the hand-written {@link AgentProfile} interface must agree in
// BOTH directions. If either drifts (a field added to one only, an incompatible
// type), `tsc` fails here — the guard that was missing when the two silently
// diverged. Bidirectional assignability (not nominal identity) is the contract.
type MutuallyAssignable<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;
const _agentProfileSchemaMatchesInterface: MutuallyAssignable<
  z.infer<typeof agentProfileSchema>,
  AgentProfile
> = true;
void _agentProfileSchemaMatchesInterface;

// Plain assignability cannot see a missing OPTIONAL field: an object type
// without `x?` is assignable to one with it, in both directions. Since nearly
// every profile field is optional, comparing the same shapes with optionality
// removed is what actually catches a field added to one side only — and a field
// missing from this strict schema means valid profiles get rejected at runtime.
// Applied at the top level and again inside the prompt, whose two intents are
// distinct enough that losing one is a silent semantic change, not a parse error.
const _agentProfileSchemaFieldsMatchInterface: MutuallyAssignable<
  Required<z.infer<typeof agentProfileSchema>>,
  Required<AgentProfile>
> = true;
void _agentProfileSchemaFieldsMatchInterface;

const _agentProfilePromptSchemaFieldsMatchInterface: MutuallyAssignable<
  Required<z.infer<typeof agentProfilePromptSchema>>,
  Required<AgentProfilePrompt>
> = true;
void _agentProfilePromptSchemaFieldsMatchInterface;

/**
 * A registered capability: a stable id paired with its canonical
 * {@link AgentProfile}. `definition` is the full profile (prompt/model/tools/
 * mcp/permissions), so a capability carries the whole agent shape, not just a
 * system prompt. The platform capability registry validates and stores these.
 */
export interface Capability {
  /** Stable, deterministic id — the key a workflow's `agent.run.profile` names. */
  id: string;
  /** The canonical agent profile (prompt/model/tools/mcp/permissions). */
  definition: AgentProfile;
  /**
   * Recommended compute tier for a sandbox running this capability. A dispatcher
   * uses it as the size DEFAULT when the caller does not pick one — so a
   * capability that only ever does thin work defaults to a small box instead of
   * a maxed one. The caller may always override it per dispatch. Omitted → the
   * dispatcher's own default tier.
   */
  recommendedSize?: SandboxSizePreset;
}

export const capabilitySchema: z.ZodType<Capability> = z.strictObject({
    id: z.string().min(1),
    definition: agentProfileSchema as z.ZodType<AgentProfile>,
    recommendedSize: z.enum(SANDBOX_SIZE_PRESET_NAMES).optional(),
});


export * from "./proxy-secrets.js";
