import { z } from "zod";
import type {
  AgentCandidateExecutionPlanEvidence,
  AgentCandidateExecutionPlanMaterial,
  AgentCandidateMaterializationReceipt,
  CandidateExecutionEvidence,
  Sha256Digest,
} from "./agent-candidate.js";
import {
  canonicalCandidateDigest,
  isCanonicalJsonValue,
  omitTopLevelDigest,
  sha256DigestSchema,
} from "./agent-candidate-schema-common.js";
import {
  type AgentCandidateSearchAdmission,
  agentCandidateSearchAdmissionSchema,
} from "./agent-candidate-search-admission.js";

export interface AgentCandidateSearchRunCellMaterial {
  kind: "agent-candidate-search-run-cell-v1";
  admission: AgentCandidateSearchAdmission;
  attempt: number;
}

export interface AgentCandidateSearchRunCell extends AgentCandidateSearchRunCellMaterial {
  digest: Sha256Digest;
}

export interface AgentCandidateSearchExecutionPlanMaterial
  extends Omit<AgentCandidateExecutionPlanMaterial, "kind" | "runCell"> {
  kind: "agent-candidate-search-execution-plan-material-v1";
  runCell: AgentCandidateSearchRunCell;
}

export interface AgentCandidateSearchExecutionPlanEvidence
  extends Omit<AgentCandidateExecutionPlanEvidence, "kind" | "material"> {
  kind: "agent-candidate-search-execution-plan-v1";
  material: AgentCandidateSearchExecutionPlanMaterial;
}

export interface AgentCandidateSearchMaterializationReceipt
  extends Omit<AgentCandidateMaterializationReceipt, "kind" | "executionPlan"> {
  kind: "agent-candidate-search-materialization-v1";
  executionPlan: AgentCandidateSearchExecutionPlanEvidence;
}

/** Exploratory evidence cannot satisfy the paired comparison contract. */
export interface AgentCandidateSearchExecutionEvidence
  extends Omit<CandidateExecutionEvidence, "kind" | "materializationReceipt"> {
  kind: "agent-candidate-search-execution-evidence-v1";
  materializationReceipt: AgentCandidateSearchMaterializationReceipt;
}

const runCellMaterialSchema = z.object({
  kind: z.literal("agent-candidate-search-run-cell-v1"),
  admission: agentCandidateSearchAdmissionSchema,
  attempt: z.number().int().positive().safe(),
}).strict() satisfies z.ZodType<AgentCandidateSearchRunCellMaterial>;

export const agentCandidateSearchRunCellSchema = runCellMaterialSchema
  .extend({ digest: sha256DigestSchema })
  .strict()
  .superRefine((cell, ctx) => {
    refineSearchEvidenceDigest(cell.admission, ctx, ["admission", "digest"]);
    refineSearchEvidenceDigest(cell, ctx, ["digest"]);
  }) satisfies z.ZodType<AgentCandidateSearchRunCell>;

export function sealAgentCandidateSearchRunCell(
  material: AgentCandidateSearchRunCellMaterial,
): AgentCandidateSearchRunCell {
  const value = runCellMaterialSchema.parse(material);
  return agentCandidateSearchRunCellSchema.parse({
    ...value,
    digest: canonicalCandidateDigest(value),
  });
}

/** Shared digest check for the versioned standalone evidence documents. */
export function refineSearchEvidenceDigest(
  value: { digest: Sha256Digest },
  ctx: z.RefinementCtx,
  path: string[],
): void {
  const material = omitTopLevelDigest(value);
  if (!isCanonicalJsonValue(material) || canonicalCandidateDigest(material) !== value.digest) {
    ctx.addIssue({ code: "custom", path, message: "search execution evidence digest is invalid" });
  }
}
