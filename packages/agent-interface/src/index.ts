/** Shared types and interfaces for SDK provider adapters. */

export * from "./parts.js";
export * from "./stream-events.js";
export * from "./execution-types.js";
export * from "./execution-usage-log.js";
export * from "./execution-failure.js";
export * from "./backend-message.js";
export * from "./provider-config.js";
export * from "./host-services.js";
export * from "./mcp.js";
export * from "./provider-adapter.js";

export type * from "./environment-provider.js";
export type { AgentEnvironmentLifetime } from "./environment-lifetime.js";
export {
  AgentEnvironmentCapabilitiesSchema,
  AgentEnvironmentReadOnlyGetOptionsSchema,
  AgentRuntimeAttachmentsSchema,
  AgentNativeContextContinuationAdmissionSchema,
  AgentNativeContextContinuationResultSchema,
  AgentTurnInputSchema,
  AgentTurnResultSchema,
  agentEnvironmentCreateInputDigest,
  agentNativeContextContinuationAdmissionMatchesRequest,
  agentNativeContextContinuationResultMatchesRequest,
  AccountUsageSchema,
  AgentEnvironmentObservationSchema,
  AgentEnvironmentStatusSchema,
  ComputeBillingSchema,
  EnvironmentLifecycleSchema,
  ModelUsageSchema,
  ObservationProvenanceSchema,
  PlacementDescriptorSchema,
  ProviderIdentitySchema,
  ResourceProfileSchema,
  ResourceUseSampleSchema,
  SafeEndpointSchema,
  agentEnvironmentObservationIdentityMatches,
  observationContainsCredential,
  observationOf,
  AgentInteractiveSessionAttachSchema,
  AgentInteractiveSessionControlClaimAcknowledgementSchema,
  AgentInteractiveSessionControlClaimRequestSchema,
  AgentInteractiveSessionControlClaimSchema,
  AgentInteractiveSessionPromptAcknowledgementSchema,
  AgentInteractiveSessionPromptCommandSchema,
  AgentInteractiveSessionRefSchema,
  AgentInteractiveSessionStartSchema,
  AgentInteractiveSessionStopAcknowledgementSchema,
  AgentInteractiveSessionStopCommandSchema,
  AgentInteractiveSessionStatusSchema,
  agentInteractiveSessionControlClaimAcknowledgementMatchesRequest,
  agentInteractiveSessionControlClaimRequestDigest,
  agentInteractiveSessionControlClaimMatchesRef,
  agentInteractiveSessionControlClaimIsNewer,
  agentInteractiveSessionPromptAcknowledgementMatchesCommand,
  agentInteractiveSessionPromptRequestDigest,
  agentInteractiveSessionStopAcknowledgementMatchesCommand,
  agentInteractiveSessionStopRequestDigest,
  agentInteractiveSessionRefMatchesStart,
  agentInteractiveSessionRunRef,
  agentInteractiveSessionStatusMatchesRef,
  dispatchedInteractiveSessionRunRef,
  dispatchedInteractiveSessionStart,
  exactAgentInteractiveSessionStart,
  createAgentEnvironmentWithIdempotency,
  canonicalWorkspaceCwd,
  MAX_WORKSPACE_CWD_LENGTH,
  workspaceCwdSchema,
  workspaceCwdPathForBase,
  WorkspaceRequestSchema,
  ResourceRequestSchema,
  TerminalAttachRequestSchema,
  TerminalAttachResultSchema,
  TerminalDetachAckSchema,
  TerminalInputSchema,
  TerminalOutputEventSchema,
  TerminalReplayWindowSchema,
  TerminalResizeSchema,
  TerminalSessionRefSchema,
  terminalAttachResultMatchesRequest,
  terminalSessionUsable,
} from "./environment-provider.js";
export * from "./environment-provider-error.js";
export * from "./environment-retained-file.js";
export * from "./plan.js";
export * from "./runtime-control.js";
export * from "./portable-context.js";
export * from "./workspace-branching.js";
export * from "./workspace-snapshot.js";
export * from "./interaction.js";
export * from "./agent-candidate.js";
export * from "./agent-candidate-schema.js";
export type { Sha256Digest } from "./agent-candidate.js";
export {
  canonicalCandidateBytes,
  canonicalCandidateDigest,
  canonicalCandidateJson,
  looksLikeCredential,
  sha256Bytes,
  sha256DigestSchema,
  sha256Utf8,
} from "./agent-candidate-schema-common.js";
export { numbersApproximatelyEqual } from "./number-validation.js";
export * from "./agent-candidate-promotion-schema.js";
export { agentCandidateEvaluationPolicySchema } from "./agent-improvement-measurement-schema.js";
export * from "./agent-improvement-source.js";
export * from "./agent-profile-improvement.js";
export * from "./agent-profile-improvement-schema.js";
export * from "./agent-execution-limits.js";
export * from "./agent-profile.js";
export * from "./agent-profile-snapshot.js";
export * from "./agent-profile-activation.js";
export * from "./agent-profile-materialization.js";
export * from "./agent-profile-measurements.js";
export * from "./agent-execution-preparation.js";
export * from "./agent-workspace-lease.js";
export * from "./deep-freeze.js";
export * from "./profile-diff.js";
export * from "./profile-provenance.js";
export * from "./harness.js";
export * from "./harness-capabilities.js";
export * from "./profile-schema.js";
export * from "./profile-output-schema.js";
export * from "./profile-security.js";
export * from "./sandbox-size.js";
export {
  // Every bound a consumer may be asked to honour is public, so a package that WRITES values
  // this contract validates can assert its own limits fit — the seam test in agent-provider-tangle
  // does exactly that, after three bound mismatches shipped through it (agent-sdk#311, #312, #314).
  CONTRACT_MAX_ARRAY_LENGTH,
  CONTRACT_MAX_CONFIDENTIAL_ATTESTATION_QUOTE_LENGTH,
  CONTRACT_MAX_IDENTIFIER_LENGTH,
  CONTRACT_MAX_JSON_BYTES,
  CONTRACT_MAX_JSON_DEPTH,
  CONTRACT_MAX_JSON_NODES,
  CONTRACT_MAX_MAP_ENTRIES,
  CONTRACT_MAX_STRING_LENGTH,
  boundedEventContentJsonSchema,
  boundedEventContentRecordSchema,
  boundedEventContentStringSchema,
  isBoundedEventContentJson,
} from "./contract-limits.js";

export { AgentEnvironmentEgressAllowDomainSchema, AgentEnvironmentEgressPolicySchema } from "./environment-requests.js";

export * from "./native-session-event.js";

export * from "./learning-state.js";
export { ownPropertyRecordSchema } from "./own-property-record.js";
export * from "./proxy-secrets.js";

export * from "./speaker.js";

export * from "./problem-report.js";
