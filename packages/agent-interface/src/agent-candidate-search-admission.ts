import { z } from "zod";
import type {
  AgentCandidateBenchmarkCellRef,
  AgentCandidateBenchmarkSuiteInputs,
  Sha256Digest,
} from "./agent-candidate.js";
import { agentCandidateBenchmarkCellRefSchema } from "./agent-candidate-execution-plan-schema.js";
import {
  canonicalCandidateDigest,
  isWellFormedUnicode,
  omitTopLevelDigest,
  sha256DigestSchema,
} from "./agent-candidate-schema-common.js";

/** An evaluator-owned admission to score one bundle during search. */
export interface AgentCandidateSearchAdmissionMaterial
  extends AgentCandidateBenchmarkCellRef {
  kind: "agent-candidate-search-admission-v1";
  searchId: string;
  cellId: string;
  split: "train" | "selection";
  unitId: string;
  taskId: string;
  bundleDigest: Sha256Digest;
  taskDigest: Sha256Digest;
  seed: number;
  /** Selects which measured Knowledge hash the exact snapshot must verify. */
  knowledgeRole?: "baseline" | "candidate";
}

/** Stable across the attempts allowed by the admitted benchmark task. */
export interface AgentCandidateSearchAdmission
  extends AgentCandidateSearchAdmissionMaterial {
  digest: Sha256Digest;
}

const identifier = z.string().refine(
  (value) => value.trim().length > 0 && isWellFormedUnicode(value),
  "Expected a nonempty identifier",
);

const agentCandidateSearchAdmissionMaterialSchema = agentCandidateBenchmarkCellRefSchema
  .extend({
    kind: z.literal("agent-candidate-search-admission-v1"),
    searchId: identifier,
    cellId: identifier,
    split: z.enum(["train", "selection"]),
    unitId: identifier,
    taskId: identifier,
    bundleDigest: sha256DigestSchema,
    taskDigest: sha256DigestSchema,
    seed: z.number().int().safe(),
    knowledgeRole: z.enum(["baseline", "candidate"]).optional(),
  })
  .strict() satisfies z.ZodType<AgentCandidateSearchAdmissionMaterial>;

export const agentCandidateSearchAdmissionSchema = agentCandidateSearchAdmissionMaterialSchema
  .extend({ digest: sha256DigestSchema })
  .strict() satisfies z.ZodType<AgentCandidateSearchAdmission>;

export function sealAgentCandidateSearchAdmission(
  material: AgentCandidateSearchAdmissionMaterial,
): AgentCandidateSearchAdmission {
  const exact = agentCandidateSearchAdmissionMaterialSchema.parse(material);
  return agentCandidateSearchAdmissionSchema.parse({
    ...exact,
    digest: canonicalCandidateDigest(exact),
  });
}

/** Verify the bytes against the evaluator's admitted search work and benchmark.
 * The evaluator must resolve `expected` from its own authority before calling. */
export function verifyAgentCandidateSearchAdmission(
  input: unknown,
  expected: Pick<
    AgentCandidateSearchAdmissionMaterial,
    | "searchId"
    | "cellId"
    | "split"
    | "unitId"
    | "taskId"
    | "repetition"
    | "bundleDigest"
    | "knowledgeRole"
  > & { benchmark: AgentCandidateBenchmarkSuiteInputs },
): AgentCandidateSearchAdmission {
  const admission = agentCandidateSearchAdmissionSchema.parse(input);
  if (canonicalCandidateDigest(omitTopLevelDigest(admission)) !== admission.digest) {
    throw new Error("candidate search admission digest is invalid");
  }
  const { suite, tasks } = expected.benchmark;
  const task = tasks[admission.taskIndex];
  const seed = suite.seeds[admission.taskIndex * suite.reps + admission.repetition];
  if (
    admission.searchId !== expected.searchId ||
    admission.cellId !== expected.cellId ||
    admission.split !== expected.split ||
    admission.unitId !== expected.unitId ||
    admission.taskId !== expected.taskId ||
    admission.bundleDigest !== expected.bundleDigest ||
    admission.knowledgeRole !== expected.knowledgeRole ||
    admission.repetition !== expected.repetition ||
    admission.repetition >= suite.reps ||
    admission.suiteDigest !== suite.digest ||
    canonicalCandidateDigest(omitTopLevelDigest(suite)) !== suite.digest ||
    !task ||
    admission.taskId !== task.scenario.id ||
    admission.taskDigest !== task.digest ||
    suite.taskDigests[admission.taskIndex] !== task.digest ||
    canonicalCandidateDigest(omitTopLevelDigest(task)) !== task.digest ||
    admission.seed !== seed
  ) {
    throw new Error("candidate search admission does not match the approved cell and benchmark");
  }
  return admission;
}
