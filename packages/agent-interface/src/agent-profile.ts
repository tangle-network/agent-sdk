import type { AgentFileOutputPolicy } from "./profile-file-output.js";
import type { AgentOutputSchema } from "./profile-output-schema.js";
/**
 * Provider-neutral agent profile types for public SDK consumers.
 *
 * These model portable agent intent at the application boundary. Individual
 * backends translate this shape into their own native profile/configuration
 * formats internally. Profile content participates in unsalted public identity.
 * Prompts, resources, metadata, commands, paths, and secret-reference keys are
 * caller-declared public data; recognizable credential patterns are refused as
 * defense in depth, not as proof that arbitrary text is non-secret. MCP and hook
 * secret-capable fields structurally require tagged public values or opaque
 * secret references, which a private executor resolves only after identity is
 * fixed. This package is the canonical public home for these symbols.
 */

import type { ProxySecretBinding, ProxySecretCapabilities } from "./proxy-secrets.js";
import type { HarnessType } from "./harness.js";
import type { Sha256Digest } from "./agent-candidate.js";

/**
 * Permission policy value for a capability.
 */
export type AgentProfilePermissionValue = "allow" | "ask" | "deny";

export type AgentProfilePermission =
  | AgentProfilePermissionValue
  | Record<string, AgentProfilePermissionValue>;

/**
 * Generic resource reference that can be resolved into a file or instruction.
 */
export type AgentProfileResourceRef =
  | {
      kind: "inline";
      name: string;
      content: string;
    }
  | {
      kind: "github";
      /**
       * Optional repository in "owner/repo" form. When omitted, providers may
       * only resolve the path if they have an ambient repository context.
       */
      repository?: string;
      path: string;
      ref?: string;
      name?: string;
    };

/**
 * Helper for creating typed inline resource refs.
 */
export function defineInlineResource(
  name: string,
  content: string,
): AgentProfileResourceRef {
  return { kind: "inline", name, content };
}

/**
 * Helper for creating typed GitHub-backed resource refs.
 */
export function defineGitHubResource(
  path: string,
  options: { repository?: string; ref?: string; name?: string } = {},
): AgentProfileResourceRef {
  return {
    kind: "github",
    path,
    ...(options.repository === undefined
      ? {}
      : { repository: options.repository }),
    ...(options.ref === undefined ? {} : { ref: options.ref }),
    ...(options.name === undefined ? {} : { name: options.name }),
  };
}

/**
 * Resource mounted into a backend workspace.
 */
export interface AgentProfileFileMount {
  path: string;
  resource: AgentProfileResourceRef;
  executable?: boolean;
}

/**
 * Provider-neutral resource bundle.
 */
export const MAX_PROFILE_KNOWLEDGE_SOURCES = 16;

/** Immutable Hub source generation. This is public identity, never retrieval authority. */
export interface AgentProfileKnowledgeRef {
  sourceId: string;
  generation: string;
}

export interface AgentProfileResources {
  /** Owner-authorized source generations resolved by the execution host before admission.
   * Source content and credentials must never be inlined into a profile or prompt. */
  knowledge?: AgentProfileKnowledgeRef[];
  /**
   * Generic files to materialize into the agent workspace before execution.
   */
  files?: AgentProfileFileMount[];
  /**
   * Provider-native tool files. Backends materialize these into their standard
   * discovery location when they support file-based tools.
   */
  tools?: AgentProfileResourceRef[];
  /**
   * Agent Skills (`SKILL.md`) packages. Supported by Cursor, Claude Code,
   * Codex-compatible layouts, OpenCode, and Hermes-style skill harnesses.
   */
  skills?: AgentProfileResourceRef[];
  /**
   * Provider-native subagent definition files.
   */
  agents?: AgentProfileResourceRef[];
  /**
   * Provider-native slash command files.
   */
  commands?: AgentProfileResourceRef[];
  /**
   * Additional instructions injected into the agent context.
   */
  instructions?: string | AgentProfileResourceRef;
  /**
   * Fail initialization when a provider cannot materialize a resource.
   */
  failOnError?: boolean;
}

/**
 * Portable reasoning/thinking effort. Backends map it to their native control at materialization:
 * codex `model_reasoning_effort`, kimi `--thinking`/`--no-thinking`, claude thinking budget.
 * Ordered low→high:
 *   - `none`     — extended thinking OFF (no reasoning budget at all)
 *   - `minimal`  — thinking ON, the lowest budget (distinct from `none`)
 *   - `low` / `medium` / `high` / `xhigh`
 *   - `ultracode` — maximum (Claude Code's `max` and Codex's `ultra` reconcile here).
 * A backend without a matching native tier may clamp down to its strongest supported level, but it
 * must never turn reasoning on for `none` or silently increase a requested effort.
 */
export const REASONING_EFFORTS = Object.freeze([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "ultracode",
] as const);

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** Model selection hints for backends. */
export interface AgentProfileModelHints {
  /** Preferred default model, commonly provider/model. */
  default?: string;
  /** Preferred small/cheap model for lightweight work. */
  small?: string;
  /** Optional provider preference hint. */
  provider?: string;
  /**
   * Reasoning/thinking effort hint — a first-class, portable model dimension (not buried in
   * `extensions`). Backends map it to their native control at materialization.
   *
   * This is a quality dial, not a spend limit. It never bounds token count.
   */
  reasoningEffort?: ReasoningEffort;
  /** Positive maximum billed visible answer tokens per completion, independent of reasoning/total ceilings. */
  maxVisibleOutputTokens?: number;
  /** Positive maximum billed hidden reasoning tokens per completion, separate from visible answer tokens. */
  maxReasoningTokens?: number;
  /** Positive total ceiling for billed visible/hidden completion tokens; neither individual ceiling may exceed it. */
  maxTotalOutputTokens?: number;
  /** Backend-agnostic model metadata/hints. */
  metadata?: Record<string, unknown>;
}

/** An authored subscription choice. The executor resolves account availability at run time. */
export interface AgentProfileSeat {
  /** Exact harness to use for this segment. */
  harness: HarnessType;
  /** Provider that must serve `model`; a different provider requires another stage. */
  provider: string;
  /** Exact model requested from this provider. */
  model: string;
  /** Override profile.model.reasoningEffort for this stage; omission inherits, none disables thinking. */
  reasoningEffort?: ReasoningEffort;
  /** This stage's credential intent; omitted inherits profile.model.metadata.credentialSource (absent there means router). */
  credentialSource?: "router" | "api-key" | "subscription" | "managed";
  /** Select all eligible accounts in account-manager order, or one named account. */
  selector: { kind: "all-eligible" } | { kind: "seat"; id: string };
  /** Replace the profile-level native tool map for this stage; `{}` clears it. */
  tools?: Record<string, boolean>;
  /** Replace the profile-level permission map for this stage; `{}` clears it. */
  permissions?: Record<string, AgentProfilePermission>;
}

/**
 * Prompt shaping for an agent.
 *
 * Replacement and addition are two different intents against the same channel
 * and are never interchangeable. A backend that can only do one of them must
 * refuse the other rather than substituting it, which is why
 * {@link AgentProfileCapabilities.systemPrompt} carries a separate bit for each.
 *
 * Setting `systemPrompt` and `appendSystemPrompt` together is legal and ordered:
 * the replacement is installed first and the addition composes on top of it, so
 * the effective prompt is `systemPrompt` then `appendSystemPrompt`. The pair is
 * deliberately allowed because {@link mergeAgentProfiles} composes the two
 * fields independently — refusing it would let two individually valid profiles
 * merge into an invalid one.
 */
export interface AgentProfilePrompt {
  /**
   * REPLACE the harness's own system prompt with this text.
   *
   * The harness's built-in prompt is DELETED, not extended: the model stops
   * receiving the tool descriptions, output conventions, refusal rules, and
   * workflow scaffolding it was tuned against, so behavior can move far beyond
   * the words written here. Supply a prompt that stands on its own.
   *
   * Honored only where {@link AgentProfileSystemPromptCapability.replace} is
   * true — a harness that exposes a real replacement control (`pi
   * --system-prompt <file>` with context files, skills, and prompt templates
   * off; gemini `.gemini/system.md` with `GEMINI_SYSTEM_MD=1`). A backend that
   * can only add text must reject this field. Folding it into an addition is a
   * silent semantic downgrade: the instructions the caller asked to delete stay
   * in force, and nothing in the result says so.
   */
  systemPrompt?: string;
  /**
   * ADD this text to the harness's own system prompt, which stays intact.
   *
   * The model keeps everything it was tuned against and receives this on top,
   * in the same privileged position as the system prompt. Maps to claude-code
   * `--append-system-prompt`, and to a leading `role: "system"` message on
   * harnesses that take a message list.
   *
   * Distinct from {@link AgentProfilePrompt.instructions}, which harnesses
   * materialize into their lower-privilege project-instruction surface.
   *
   * Honored only where {@link AgentProfileSystemPromptCapability.append} is
   * true.
   */
  appendSystemPrompt?: string;
  /**
   * Additional instruction lines composed into the agent's project-instruction
   * surface — the harness's `AGENTS.md` / `CLAUDE.md`-style files or its own
   * caller-instruction preamble. Lower privilege than
   * {@link AgentProfilePrompt.appendSystemPrompt} and placed wherever the
   * harness keeps caller instructions rather than in the system prompt.
   */
  instructions?: string[];
}

/** Deliberately public configuration included in profile identity. */
export interface AgentProfilePublicConfigValue {
  kind: "public";
  value: string;
}

/**
 * Opaque reference resolved only inside the private prepared executor.
 * `key` is caller-declared public identity naming provider/operator-owned
 * secret material; callers must not put the secret value in it.
 */
export interface AgentProfileSecretRef {
  kind: "secret-ref";
  key: string;
  /** Apply no decoration or a `Bearer ` prefix after private resolution. */
  format?: "raw" | "bearer";
}

/** A configuration value is public bytes or an opaque secret identity. */
export type AgentProfileConfigValue =
  | AgentProfilePublicConfigValue
  | AgentProfileSecretRef;

/**
 * Private executor port for resolving one public secret-reference identity.
 * Implementations return the raw undecorated value. Consumers must fail
 * preparation on missing or blank values and must keep resolved values out of
 * profiles, public plans, digests, receipts, diagnostics, and logs.
 */
export interface AgentProfileSecretProvider {
  get(key: string): Promise<string | undefined>;
}

/** Mark an exact configuration value as public profile material. */
export function defineAgentProfilePublicConfig(
  value: string,
): AgentProfilePublicConfigValue {
  return { kind: "public", value };
}

/** Create a secret reference whose key is caller-declared public identity. */
export function defineAgentProfileSecretRef(
  key: string,
  format?: AgentProfileSecretRef["format"],
): AgentProfileSecretRef {
  return {
    kind: "secret-ref",
    key,
    ...(format === undefined ? {} : { format }),
  };
}

/**
 * Generic subagent definition.
 */
export interface AgentSubagentProfile {
  description?: string;
  prompt?: string;
  model?: string;
  tools?: Record<string, boolean>;
  permissions?: Record<string, AgentProfilePermission>;
  maxSteps?: number;
  metadata?: Record<string, unknown>;
}

export interface AgentProfileHookCommand {
  command: string;
  timeoutMs?: number;
  blocking?: boolean;
  matcher?: string;
  env?: Record<string, AgentProfileConfigValue>;
}

export interface AgentProfileMode {
  description?: string;
  model?: string;
  prompt?: string;
  tools?: Record<string, boolean>;
  permissions?: Record<string, AgentProfilePermission>;
  metadata?: Record<string, unknown>;
}

/**
 * Confidential-execution options for sandbox backends.
 *
 * The Tangle blueprint path translates this into TEE job parameters and fails
 * closed when the requested TEE is unavailable. Callers should verify returned
 * attestation evidence before treating a session as confidential.
 */
export interface AgentProfileConfidential {
  /**
   * TEE variant requested from the operator.
   */
  tee?: "tdx" | "nitro" | "phala-dstack" | "sev-snp" | "any" | (string & {});
  /**
   * Optional hex-encoded 32-64 byte challenge for deploy-time report data.
   */
  attestationNonce?: string;
  /**
   * Require no persistence across session end when supported by the backend.
   */
  sealed?: boolean;
  /**
   * Ask the SDK/backend to create or require a fresh attestation challenge.
   */
  attestationRefresh?: boolean;
}

/**
 * Generic MCP server configuration.
 */
interface AgentProfileMcpServerBase {
  metadata?: Record<string, unknown>;
}

interface AgentProfileLocalMcpServer extends AgentProfileMcpServerBase {
  enabled?: true;
  transport?: "stdio";
  command: string;
  args?: AgentProfileConfigValue[];
  env?: Record<string, AgentProfileConfigValue>;
  cwd?: string;
  url?: never;
  headers?: never;
}

interface AgentProfileRemoteMcpServer extends AgentProfileMcpServerBase {
  enabled?: true;
  transport?: "sse" | "http";
  command?: never;
  args?: never;
  env?: never;
  cwd?: never;
  url: string;
  headers?: Record<string, AgentProfileConfigValue>;
}

interface AgentProfileDisabledMcpServer extends AgentProfileMcpServerBase {
  enabled: false;
  transport?: never;
  command?: never;
  args?: never;
  env?: never;
  cwd?: never;
  url?: never;
  headers?: never;
}

export type AgentProfileMcpServer =
  | AgentProfileLocalMcpServer
  | AgentProfileRemoteMcpServer
  | AgentProfileDisabledMcpServer;

/**
 * Hub-managed integration grant. The sandbox runtime resolves each declared
 * connection/capability pair into an MCP tool backed by Tangle Hub policy.
 */
export interface AgentProfileConnection {
  /**
   * Hub connection id selected by the user, for example a connected Gmail
   * account.
   */
  connectionId: string;
  /**
   * Capability paths explicitly granted to the agent.
   */
  capabilities: string[];
  /**
   * Optional MCP server alias. Must be unique after profile merge.
   */
  alias?: string;
}

/** Router namespace reserved for checkpoint-backed models. Receipt-free profiles cannot use it. */
export const TRAINED_MODEL_PREFIX = "tangle-trained/";

/** An immutable Router alias; serving must independently attest this artifact-to-route binding. */
export function trainedModelIdForArtifact(digest: Sha256Digest): string {
  return `${TRAINED_MODEL_PREFIX}${digest.slice("sha256:".length)}`;
}

/** Identity of a task whose data was exposed to training or model selection. */
export interface AgentTrainingTask {
  benchmark: string;
  task: string;
  contentDigest: Sha256Digest;
}

/** Complete exposure inventory, derived from the exact dataset delivered to a trainer. */
export interface AgentTrainingDatasetIdentity {
  digest: Sha256Digest;
  taskSetDigest: Sha256Digest;
  tasks: AgentTrainingTask[];
}

export interface AgentTrainingReceipt {
  version: 1;
  dataset: AgentTrainingDatasetIdentity;
  parentProfileDigest: Sha256Digest;
  /** Null only when the parent has no training receipt. */
  parentReceiptDigest: Sha256Digest | null;
  executionRef: Sha256Digest;
  trainer: {
    mode: "command" | "managed";
    id: string;
    revision: Sha256Digest;
    /** Public hyperparameters only; credentials belong to the private executor. */
    parameters: Record<string, string | number | boolean | null>;
  };
  checkpoint: {
    artifactDigest: Sha256Digest;
    artifactBytes: number;
    routerModelId: string;
    /** Digest of independently verified serving evidence, not trainer stdout. */
    servingDigest: Sha256Digest;
  };
}

export interface AgentProfileTraining {
  receipt: AgentTrainingReceipt;
  /** Immediate parent first, terminating at a receipt with parentReceiptDigest=null. */
  ancestors: AgentTrainingReceipt[];
}

export interface AgentProfileMetadata extends Record<string, unknown> {
  /** Reserved: a trained model is admitted only with a complete checkpoint receipt. */
  training?: AgentProfileTraining;
}

/** A logical name only. Paths, storage identities and credentials are resolved by the owner. */
export interface AgentWorkspaceSelection {
  name: string;
}

/**
 * Who a profile's sandbox runs commands as: `user` is uid 1000 with no way to
 * become root, `rootless` is root inside the sandbox's own user namespace, and
 * `root` is real root in the guest.
 */
export const AGENT_PROFILE_PRIVILEGES = Object.freeze(["user", "rootless", "root"] as const);

export type AgentProfilePrivilege = (typeof AGENT_PROFILE_PRIVILEGES)[number];

/**
 * Public provider-neutral agent profile contract.
 * How to write one, with a whole example: docs/agent-profile.md in this package.
 */
export interface AgentProfile {
  /** Requested durable workspace in the target sandbox; the launcher verifies execution authority. */
  workspace?: AgentWorkspaceSelection;
  /**
   * Who the profile's sandbox runs commands as. Unset uses the account's
   * default, then `user`. A value the platform cannot run is refused with a
   * `PRIVILEGE_*` code, never run as `user` instead.
   */
  privilege?: AgentProfilePrivilege;
  /** Runtime-owned retained regular-file output for this profile only. */
  outputFile?: AgentFileOutputPolicy;
  /** Native structured output for this profile only, bound to its retained terminal result. */
  outputSchema?: AgentOutputSchema;
  /** Runtime projects the last assistant message of a complete retained turn as { content: string }. */
  outputText?: true;
  name?: string;
  description?: string;
  version?: string;
  tags?: string[];
  prompt?: AgentProfilePrompt;
  model?: AgentProfileModelHints;
  /**
   * Preferred execution harness for this profile — the coding-CLI runtime that
   * materializes and runs it (`claude-code`, `codex`, `opencode`, `pi`, …).
   *
   * This optional authored preference participates in canonical profile
   * identity. An executor MAY override it for one run; the effective profile and
   * execution receipt then bind that override without changing what was
   * authored. When unset, the caller/executor chooses. Formalizes what runtimes
   * already read as `profile.harness`; making it typed also lets an improvement
   * loop optimize harness routing as a first-class lever.
   */
  harness?: HarnessType;
  /**
   * Ordered, authored subscription chain for one logical agent. The first
   * stage must match `harness`, `model.provider`, and `model.default` above.
   * Omission preserves the existing single-provider execution policy.
   */
  seats?: AgentProfileSeat[];
  /** Reference-only proxy custody. Overlay replaces the entire selection; [] clears it.
   * Authorization and issuer scope remain outside this authored profile. */
  proxySecrets?: ProxySecretBinding[];
  permissions?: Record<string, AgentProfilePermission>;
  tools?: Record<string, boolean>;
  mcp?: Record<string, AgentProfileMcpServer>;
  connections?: AgentProfileConnection[];
  subagents?: Record<string, AgentSubagentProfile>;
  resources?: AgentProfileResources;
  hooks?: Record<string, AgentProfileHookCommand[]>;
  modes?: Record<string, AgentProfileMode>;
  confidential?: AgentProfileConfidential;
  metadata?: AgentProfileMetadata;
  /**
   * Non-portable backend-specific extensions.
   *
   * Use this only for features that cannot be expressed generically.
   * SDK consumers should treat extension keys as backend namespaces.
   */
  extensions?: Record<string, Record<string, unknown> | undefined>;
}

/**
 * Helper for declaring typed profiles in application code.
 */
export function defineAgentProfile<T extends AgentProfile>(profile: T): T {
  return profile;
}

/**
 * What a backend can do to the harness's system prompt.
 *
 * Two independent bits, because most harnesses can do exactly one of them. A
 * single boolean cannot separate "I delete the built-in prompt and install
 * yours" from "I keep the built-in prompt and add yours to it", so a caller
 * reading it has no way to tell whether a requested replacement will actually
 * happen. Neither bit implies the other: declare each from what the backend's
 * materialization really does, not from whether it accepts the field.
 */
export interface AgentProfileSystemPromptCapability {
  /**
   * The backend honors {@link AgentProfilePrompt.systemPrompt} by deleting the
   * harness's own system prompt and installing the caller's. `false` means a
   * profile carrying `systemPrompt` must be REFUSED — never quietly added to
   * the built-in prompt instead.
   */
  replace: boolean;
  /**
   * The backend honors {@link AgentProfilePrompt.appendSystemPrompt} by keeping
   * the harness's own system prompt and adding the caller's text to it.
   */
  append: boolean;
}

/**
 * Capabilities describing how a backend interprets AgentProfile.
 */
export interface AgentProfileCapabilities {
  namedProfiles: boolean;
  /** Absent means proxy-only profiles must be refused before secret resolution. */
  proxySecrets?: ProxySecretCapabilities;
  systemPrompt: AgentProfileSystemPromptCapability;
  instructions: boolean;
  tools: boolean;
  permissions: boolean;
  mcp: boolean;
  subagents: boolean;
  resources: {
    files: boolean;
    instructions: boolean;
    tools?: boolean;
    skills?: boolean;
    agents?: boolean;
    commands?: boolean;
  };
  hooks?: boolean;
  modes?: boolean;
  runtimeUpdate: boolean;
  validation: boolean;
  /**
   * Backend extension namespaces understood by this backend.
   */
  extensions?: string[];
}

/**
 * Validation issue for a profile/backend pairing.
 */
export interface AgentProfileValidationIssue {
  level: "error" | "warning" | "info";
  code: string;
  message: string;
  path?: string;
}

/**
 * Validation output for a provider adapter.
 */
export interface AgentProfileValidationResult {
  ok: boolean;
  issues: AgentProfileValidationIssue[];
  normalizedProfile?: AgentProfile;
}

/**
 * Layer objects the way a spread would, except that an `undefined` entry means
 * "not specified" and is never written to the result.
 *
 * Profile identity is an RFC 8785 digest over the profile, and canonicalization
 * enumerates own keys: `{ tools: undefined }` is a different document from `{}`,
 * so writing a key with no value moves the digest of a profile whose content did
 * not change, or is refused outright by the canonical JSON domain. Later sources
 * therefore win only where they carry a value; removal is expressed through
 * {@link AgentProfileDiff}'s `remove` channel, never by overlaying `undefined`.
 */
function assignDefined<T extends object>(
  ...sources: readonly (Partial<T> | undefined)[]
): Partial<T> {
  const merged: Record<string, unknown> = {};
  for (const source of sources) {
    if (source === undefined) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) {
        // Define own data properties like object spread, including __proto__.
        Object.defineProperty(merged, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
  }
  return merged as Partial<T>;
}

function mergeStringArrays(
  base: string[] | undefined,
  overlay: string[] | undefined,
): string[] | undefined {
  if (!base && !overlay) return undefined;
  return [...(base ?? []), ...(overlay ?? [])];
}

/**
 * Additive prompt text composes instead of overwriting: an overlay that adds
 * one line must not delete what the base added. `systemPrompt` keeps
 * overlay-wins semantics because two replacements cannot both apply, while two
 * additions always can. An explicitly empty addition contributes no separator.
 */
function mergeAppendedSystemPrompts(
  base: string | undefined,
  overlay: string | undefined,
): string | undefined {
  if (base === undefined || base === "") return overlay ?? base;
  if (overlay === undefined || overlay === "") return base;
  return `${base}\n\n${overlay}`;
}

function mergeRecord<T extends Record<string, unknown>>(
  base: T | undefined,
  overlay: T | undefined,
): T | undefined {
  if (!base && !overlay) return undefined;
  return assignDefined<T>(base, overlay) as T;
}

function mergeOptionalArrays<T>(
  base: T[] | undefined,
  overlay: T[] | undefined,
): T[] | undefined {
  if (!base && !overlay) return undefined;
  return [...(base ?? []), ...(overlay ?? [])];
}

/** A source has one effective immutable generation; an overlay explicitly repins it. */
function mergeKnowledgeRefs(
  base: AgentProfileKnowledgeRef[] | undefined,
  overlay: AgentProfileKnowledgeRef[] | undefined,
): AgentProfileKnowledgeRef[] | undefined {
  if (!base && !overlay) return undefined;
  const refs = new Map<string, AgentProfileKnowledgeRef>();
  for (const ref of [...(base ?? []), ...(overlay ?? [])]) {
    refs.set(ref.sourceId, { ...ref });
  }
  return [...refs.values()];
}

/**
 * Merge two public AgentProfile values.
 *
 * Overlay fields win on conflicts, but only where they carry a value: an
 * `undefined` entry reads as "not specified" and keeps the base value, because
 * removal is the `remove` channel's job on {@link AgentProfileDiff}. Keys that
 * resolve to nothing are omitted rather than written as `undefined` — RFC 8785
 * canonicalization enumerates own keys, so a present-but-undefined key is a
 * different document from an absent one.
 *
 * Additive fields compose instead of overwriting: array-like instruction sets
 * are concatenated, and `prompt.appendSystemPrompt` values are joined
 * base-first with a blank line between them.
 */
export function mergeAgentProfiles(
  base: AgentProfile | undefined,
  overlay: AgentProfile | undefined,
): AgentProfile | undefined {
  if (!base && !overlay) return undefined;

  const mergedPrompt =
    base?.prompt || overlay?.prompt
      ? assignDefined<AgentProfilePrompt>(base?.prompt, overlay?.prompt, {
          appendSystemPrompt: mergeAppendedSystemPrompts(
            base?.prompt?.appendSystemPrompt,
            overlay?.prompt?.appendSystemPrompt,
          ),
          instructions: mergeStringArrays(
            base?.prompt?.instructions,
            overlay?.prompt?.instructions,
          ),
        })
      : undefined;

  const mergedResources =
    base?.resources || overlay?.resources
      ? assignDefined<AgentProfileResources>(
          base?.resources,
          overlay?.resources,
          {
            knowledge: mergeKnowledgeRefs(
              base?.resources?.knowledge,
              overlay?.resources?.knowledge,
            ),
            files: mergeOptionalArrays(
              base?.resources?.files,
              overlay?.resources?.files,
            ),
            tools: mergeOptionalArrays(
              base?.resources?.tools,
              overlay?.resources?.tools,
            ),
            skills: mergeOptionalArrays(
              base?.resources?.skills,
              overlay?.resources?.skills,
            ),
            agents: mergeOptionalArrays(
              base?.resources?.agents,
              overlay?.resources?.agents,
            ),
            commands: mergeOptionalArrays(
              base?.resources?.commands,
              overlay?.resources?.commands,
            ),
            instructions:
              overlay?.resources?.instructions ?? base?.resources?.instructions,
          },
        )
      : undefined;

  return assignDefined<AgentProfile>(base, overlay, {
    prompt: mergedPrompt,
    permissions: mergeRecord(base?.permissions, overlay?.permissions),
    tools: mergeRecord(base?.tools, overlay?.tools),
    mcp: mergeRecord(base?.mcp, overlay?.mcp),
    connections: mergeOptionalArrays(base?.connections, overlay?.connections),
    subagents: mergeRecord(base?.subagents, overlay?.subagents),
    resources: mergedResources,
    hooks: mergeRecord(base?.hooks, overlay?.hooks),
    modes: mergeRecord(base?.modes, overlay?.modes),
    metadata: mergeRecord(base?.metadata, overlay?.metadata),
    extensions: mergeRecord(base?.extensions, overlay?.extensions),
  });
}

/**
 * One block of standing guidance composed into a profile's prompt.
 *
 * `source` names the layer the text came from (`harness`, `model`, or another
 * knowledge layer) and `id` names the subject, so a composed block can be
 * found and replaced later. The profile's own prompt text is never a block:
 * it is what the blocks are composed in front of.
 */
export interface AgentProfileGuidanceBlock {
  source: string;
  id: string;
  text: string;
}

/**
 * Where composed guidance lands. `appendSystemPrompt` keeps the harness's
 * system prompt and adds the guidance to it; `instructions` uses the
 * harness's caller-instruction surface, for harnesses that own no additive
 * system-prompt control.
 */
export type AgentProfileGuidanceChannel = "appendSystemPrompt" | "instructions";

const GUIDANCE_LINE =
  /^<profile-guidance source="([^"]*)" id="[^"]*">\n(?:(?!<\/profile-guidance>)[\s\S])*\n<\/profile-guidance>$/;
// A block runs from an opening marker to the first closing marker after it,
// which is how every released composer wrote blocks (2.11 text could carry an
// opener but never a closer). When a match holds a second opener and the
// markers balance from its start, the match may be an outer block cut short by
// an inner one. That extent is ambiguous, so the balanced extent is kept whole:
// recomposition may leave a stale block in such caller text, but it never
// truncates caller text. When the markers never balance, the match is a 2.11
// block whose text carried an opener, and it is replaced.
const GUIDANCE_OPEN_MARKER = "<profile-guidance ";
const GUIDANCE_CLOSE_MARKER = "</profile-guidance>";
const GUIDANCE_BLOCK =
  /<profile-guidance source="([^"]*)" id="[^"]*">\n[\s\S]*?\n<\/profile-guidance>(\n\n)?/g;

/** Options for {@link composeAgentProfileGuidance}. */
export interface AgentProfileGuidanceOptions {
  /**
   * The block sources this composition owns. Existing blocks from these
   * sources are removed before the new blocks are composed; blocks from any
   * other source stay where they are. When omitted, every previously composed
   * block is removed, as in 2.11. Pass it to keep other layers in place.
   */
  replaceSources?: readonly string[];
}

function renderGuidanceBlock(block: AgentProfileGuidanceBlock): string {
  if (/["\n]/.test(block.source) || /["\n]/.test(block.id)) {
    throw new TypeError(
      "profile guidance source and id must not contain quotes or newlines",
    );
  }
  // Only a closer can end a block early. An opener in the text is the 2.11
  // input contract, and stripGuidanceText keeps such a block whole.
  if (block.text.includes(GUIDANCE_CLOSE_MARKER)) {
    throw new TypeError(
      "profile guidance text must not contain a closing block marker",
    );
  }
  return `<profile-guidance source="${block.source}" id="${block.id}">\n${block.text}\n</profile-guidance>`;
}

/** True when the block's body, after its opening tag line, holds an opener. */
function nestsOpener(block: string): boolean {
  return block.includes(GUIDANCE_OPEN_MARKER, block.indexOf("\n"));
}

/**
 * The end of the block that opens at `offset`, counting nested markers, or -1
 * when the markers never balance (a 2.11 block whose text carried an opener).
 */
function balancedBlockEnd(text: string, offset: number): number {
  // As in GUIDANCE_BLOCK, a closer counts only at the start of a line, and an
  // opener's attributes (one line, since source and id hold no newline) are
  // skipped, so marker text inside them cannot end a block.
  const closer = `\n${GUIDANCE_CLOSE_MARKER}`;
  let depth = 0;
  let at = offset;
  for (;;) {
    const open = text.indexOf(GUIDANCE_OPEN_MARKER, at);
    const close = text.indexOf(closer, at);
    if (close === -1) return -1;
    if (open !== -1 && open < close) {
      depth += 1;
      const lineEnd = text.indexOf("\n", open);
      if (lineEnd === -1) return -1;
      at = lineEnd;
    } else {
      depth -= 1;
      at = close + closer.length;
      if (depth === 0) return at;
    }
  }
}

/** The block sources a composition replaces. */
interface SourceFilter {
  has(source: string): boolean;
}
const ALL_SOURCES: SourceFilter = { has: () => true };

/** Remove previously composed guidance blocks from the owned sources. */
function stripGuidanceText(
  text: string | undefined,
  owned: SourceFilter,
): string | undefined {
  if (text === undefined || text === "") return text;
  let strippedLast = false;
  // A kept block that nests markers extends to its balanced end; every match
  // inside it is caller text and is kept too.
  let keptUntil = 0;
  let stripped = text.replace(
    GUIDANCE_BLOCK,
    (
      block: string,
      source: string,
      gap: string | undefined,
      offset: number,
    ) => {
      if (offset < keptUntil) return block;
      const end = nestsOpener(block) ? balancedBlockEnd(text, offset) : -1;
      if (!owned.has(source) || end !== -1) {
        keptUntil = Math.max(keptUntil, end);
        return block;
      }
      if (gap === undefined && offset + block.length === text.length) {
        strippedLast = true;
      }
      return "";
    },
  );
  // A removed final block leaves the separator written before it.
  if (strippedLast && stripped.endsWith("\n\n")) {
    stripped = stripped.slice(0, -2);
  }
  return stripped === "" ? undefined : stripped;
}

/**
 * True only for a whole line that is one complete composed block from an owned
 * source. A line that merely starts with an opening marker is caller text.
 */
function isOwnedGuidanceLine(line: string, owned: SourceFilter): boolean {
  const match = GUIDANCE_LINE.exec(line);
  return match !== null && owned.has(match[1]!);
}

/**
 * Compose harness, model, and other layered guidance into a profile's prompt.
 *
 * The blocks come first, in the order given, and the profile's own text comes
 * last, so the most specific instruction (the profile's) is the one a model
 * reads after the general guidance. Composition replaces the blocks a previous
 * composition added, on both channels, so recomposing after a harness or
 * model change never stacks stale guidance. By default it replaces every
 * block; with `options.replaceSources` it replaces only those sources and
 * keeps the others, such as a team's own layer, in place. Composing the same
 * blocks twice yields the same profile, and with it the same canonical
 * identity.
 */
export function composeAgentProfileGuidance(
  profile: AgentProfile,
  blocks: readonly AgentProfileGuidanceBlock[],
  channel: AgentProfileGuidanceChannel,
  options: AgentProfileGuidanceOptions = {},
): AgentProfile {
  // Without replaceSources, every composed block is replaced, as in 2.11.
  const owned: SourceFilter =
    options.replaceSources === undefined
      ? ALL_SOURCES
      : new Set(options.replaceSources);
  const prompt = profile.prompt ?? {};
  const ownAppend = stripGuidanceText(prompt.appendSystemPrompt, owned);
  const ownInstructions = prompt.instructions?.filter(
    (line) => !isOwnedGuidanceLine(line, owned),
  );
  const rendered = blocks.map(renderGuidanceBlock);

  const next: AgentProfilePrompt = { ...prompt };
  delete next.appendSystemPrompt;
  delete next.instructions;
  if (channel === "appendSystemPrompt") {
    const parts = [...rendered, ...(ownAppend ? [ownAppend] : [])];
    if (parts.length > 0) next.appendSystemPrompt = parts.join("\n\n");
    else if (ownAppend !== undefined) next.appendSystemPrompt = ownAppend;
    if (ownInstructions !== undefined) next.instructions = ownInstructions;
  } else {
    if (ownAppend !== undefined) next.appendSystemPrompt = ownAppend;
    const lines = [...rendered, ...(ownInstructions ?? [])];
    if (lines.length > 0 || prompt.instructions !== undefined) {
      next.instructions = lines;
    }
  }
  const result: AgentProfile = { ...profile };
  if (Object.keys(next).length > 0 || profile.prompt !== undefined) {
    result.prompt = next;
  }
  return result;
}

