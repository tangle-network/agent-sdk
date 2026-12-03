import { z } from "zod";
import type {
  AgentCandidateBenchmarkInputEvidence,
  AgentCandidateMaterializationReceipt,
  AgentCandidateMemoryReceipt,
  AgentCandidateRunReceipt,
  AgentCandidateTermination,
  AgentCandidateTraceEvidence,
} from "./agent-candidate.js";
import {
  type AgentCandidateSearchMaterializationReceipt,
  refineSearchEvidenceDigest,
} from "./agent-candidate-search-evidence.js";
import {
  agentCandidateArtifactRefSchema,
  agentCandidateCapturedArtifactSchema,
  agentCandidateWorkspaceSnapshotEvidenceSchema,
} from "./agent-candidate-artifact-schema.js";
import {
  agentCandidateExecutionPlanEvidenceSchema,
  agentCandidateProfileActivationSchema,
  agentCandidateResolvedModelSchema,
  agentCandidateSearchExecutionPlanEvidenceSchema,
} from "./agent-candidate-execution-plan-schema.js";
import {
  agentCandidateBenchmarkResultEvidenceSchema,
  agentCandidateModelSettlementEvidenceSchema,
  agentCandidateTaskOutcomeEvidenceSchema,
} from "./agent-candidate-outcome-schema.js";
import {
  gitObjectSchema,
  isCanonicalJsonValue,
  isSafeRelativePath,
  sha256DigestSchema,
} from "./agent-candidate-schema-common.js";
import { recordedHarnessTypeSchema } from "./harness.js";

const entrypointReceiptSchema = z
  .object({
    path: z
      .string()
      .refine(
        (value) => isSafeRelativePath(value, false),
        "entrypoint path must be a canonical candidate-relative path",
      ),
    sha256: sha256DigestSchema,
    byteLength: z.number().int().nonnegative(),
  })
  .strict();

const ociPlatformSchema = z
  .object({
    os: z.string().min(1),
    architecture: z.string().min(1),
    variant: z.string().min(1).optional(),
  })
  .strict();

const benchmarkMaterialEvidenceSchema = z
  .object({
    digest: sha256DigestSchema,
    material: agentCandidateCapturedArtifactSchema,
  })
  .strict()
  .superRefine((evidence, ctx) => {
    if (evidence.material.sha256 !== evidence.digest) {
      ctx.addIssue({
        code: "custom",
        path: ["material", "sha256"],
        message: "benchmark material artifact must match its canonical digest",
      });
    }
    if (evidence.material.byteLength === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["material", "byteLength"],
        message: "benchmark material artifact must contain canonical bytes",
      });
    }
  });

export const agentCandidateBenchmarkInputEvidenceSchema = z
  .object({
    suite: benchmarkMaterialEvidenceSchema,
    task: benchmarkMaterialEvidenceSchema,
  })
  .strict() satisfies z.ZodType<AgentCandidateBenchmarkInputEvidence>;

export const agentCandidateTraceEvidenceSchema = z
  .object({
    artifact: agentCandidateCapturedArtifactSchema,
    eventCount: z.number().int().positive(),
    modelCallCount: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((trace, ctx) => {
    if (trace.artifact.byteLength === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["artifact", "byteLength"],
        message: "trace artifact must contain captured events",
      });
    }
    if (trace.eventCount < trace.modelCallCount) {
      ctx.addIssue({
        code: "custom",
        path: ["eventCount"],
        message: "trace must contain at least one event for every model call",
      });
    }
  }) satisfies z.ZodType<AgentCandidateTraceEvidence>;

export const agentCandidateMemoryReceiptSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("disabled") }).strict(),
  z
    .object({
      mode: z.literal("isolated"),
      scope: z.literal("task"),
      effectiveNamespace: z.string().min(1),
      resetEvidenceDigest: sha256DigestSchema,
      beforeStateDigest: sha256DigestSchema,
      afterState: agentCandidateWorkspaceSnapshotEvidenceSchema,
    })
    .strict(),
]) satisfies z.ZodType<AgentCandidateMemoryReceipt>;

export const agentCandidateTerminationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exit"), exitCode: z.number().int() }).strict(),
  z
    .object({
      kind: z.literal("timeout"),
      timeoutMs: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("signal"),
      signal: z.string().regex(/^SIG[A-Z0-9]+$/),
    })
    .strict(),
  z.object({ kind: z.literal("cancelled") }).strict(),
]) satisfies z.ZodType<AgentCandidateTermination>;

const materializationReceiptSchema = z
  .object({
    digestAlgorithm: z.literal("rfc8785-sha256"),
    bundleDigest: sha256DigestSchema,
    benchmark: agentCandidateBenchmarkInputEvidenceSchema,
    profileActivation: agentCandidateProfileActivationSchema,
    candidateWorkspace: agentCandidateWorkspaceSnapshotEvidenceSchema.optional(),
    codeKind: z.enum(["disabled", "no-op", "git-patch"]),
    materializedTree: gitObjectSchema.optional(),
    harness: recordedHarnessTypeSchema,
    harnessVersion: z.string().min(1),
    container: z
      .object({
        source: z.enum(["pinned-container", "evaluator-task-container"]),
        image: z.string().min(1),
        indexDigest: sha256DigestSchema,
        manifestDigest: sha256DigestSchema,
        platform: ociPlatformSchema,
      })
      .strict(),
    resolvedModel: agentCandidateResolvedModelSchema,
    knowledgeManifestDigest: sha256DigestSchema.optional(),
    entrypoint: entrypointReceiptSchema.optional(),
    digest: sha256DigestSchema,
  })
  .strict();

function refineMaterializationReceipt(
  receipt: AgentCandidateMaterializationReceipt | AgentCandidateSearchMaterializationReceipt,
  ctx: z.RefinementCtx,
): void {
    const plan = receipt.executionPlan.material;
    const runCell = plan.runCell;
    const binding = "admission" in runCell ? runCell.admission : runCell;
    if (receipt.codeKind === "disabled") {
      if (
        receipt.materializedTree !== undefined ||
        receipt.entrypoint !== undefined ||
        receipt.candidateWorkspace !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message: "disabled code must not claim a materialized tree, entrypoint, or workspace",
        });
      }
    } else if (
      receipt.materializedTree === undefined ||
      receipt.entrypoint === undefined ||
      receipt.candidateWorkspace === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: "active code requires a materialized tree, entrypoint, and workspace receipt",
      });
    } else {
      const entrypoint = receipt.candidateWorkspace.material.files.find(
        (file) => file.path === receipt.entrypoint?.path,
      );
      if (
        entrypoint === undefined ||
        entrypoint.sha256 !== receipt.entrypoint.sha256 ||
        entrypoint.byteLength !== receipt.entrypoint.byteLength
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["entrypoint"],
          message: "entrypoint receipt must identify exact candidate-workspace bytes",
        });
      }
    }
    const checks: Array<[boolean, (string | number)[], string]> = [
      [
        receipt.bundleDigest === binding.bundleDigest,
        ["executionPlan", "material", "runCell", "bundleDigest"],
        "execution plan must bind the receipt bundle",
      ],
      [
        receipt.benchmark.suite.digest === binding.suiteDigest,
        ["benchmark", "suite", "digest"],
        "execution plan must bind the captured benchmark suite",
      ],
      [
        receipt.benchmark.task.digest === binding.taskDigest,
        ["benchmark", "task", "digest"],
        "execution plan must bind the captured benchmark task",
      ],
      [
        receipt.profileActivation.profilePlan.digest === plan.profile.planDigest,
        ["executionPlan", "material", "profile", "planDigest"],
        "execution plan must bind the exact profile plan",
      ],
      [
        JSON.stringify(plan.profile.mountPaths) ===
          JSON.stringify(
            receipt.profileActivation.profilePlan.material.files
              .filter((file) => file.root === undefined)
              .map((file) => file.relPath),
          ),
        ["executionPlan", "material", "profile", "mountPaths"],
        "execution plan must bind every workspace profile mount path",
      ],
      [
        receipt.codeKind === plan.codeKind,
        ["executionPlan", "material", "codeKind"],
        "execution plan code kind must match materialization",
      ],
      [
        receipt.harness === plan.harness &&
          receipt.harnessVersion === plan.harnessVersion,
        ["executionPlan", "material", "harness"],
        "execution plan must bind the exact harness and version",
      ],
      [
        receipt.container.source === plan.container.source &&
          receipt.container.image === plan.container.image &&
          receipt.container.indexDigest === plan.container.indexDigest &&
          receipt.container.manifestDigest === plan.container.manifestDigest &&
          receipt.container.platform.os === plan.container.platform.os &&
          receipt.container.platform.architecture ===
            plan.container.platform.architecture &&
          receipt.container.platform.variant === plan.container.platform.variant,
        ["executionPlan", "material", "container"],
        "execution plan must bind the selected container bytes",
      ],
      [
        JSON.stringify(receipt.resolvedModel) ===
          JSON.stringify(plan.model.resolved),
        ["executionPlan", "material", "model", "resolved"],
        "execution plan must bind the exact resolved model",
      ],
      [
        receipt.knowledgeManifestDigest === plan.knowledgeManifestDigest,
        ["executionPlan", "material", "knowledgeManifestDigest"],
        "execution plan knowledge must match materialization",
      ],
      [
        JSON.stringify(receipt.candidateWorkspace) ===
          JSON.stringify(plan.candidateWorkspace),
        ["executionPlan", "material", "candidateWorkspace"],
        "execution plan must bind the exact uploaded candidate workspace",
      ],
      [
        receipt.profileActivation.profilePlan.material.harness === receipt.harness,
        ["profileActivation", "profilePlan", "material", "harness"],
        "profile plan harness must match materialization",
      ],
    ];
    for (const [valid, path, message] of checks) {
      if (!valid) ctx.addIssue({ code: "custom", path, message });
    }
    if (!isCanonicalJsonValue(receipt)) {
      ctx.addIssue({
        code: "custom",
        message: "materialization receipt must contain only RFC 8785 JSON values",
      });
    }
}

export const agentCandidateMaterializationReceiptSchema = materializationReceiptSchema
  .extend({
    kind: z.literal("agent-candidate-materialization"),
    executionPlan: agentCandidateExecutionPlanEvidenceSchema,
  })
  .superRefine(refineMaterializationReceipt) satisfies z.ZodType<AgentCandidateMaterializationReceipt>;

export const agentCandidateSearchMaterializationReceiptSchema = materializationReceiptSchema
  .extend({
    kind: z.literal("agent-candidate-search-materialization-v1"),
    executionPlan: agentCandidateSearchExecutionPlanEvidenceSchema,
  })
  .superRefine((receipt, ctx) => {
    refineMaterializationReceipt(receipt, ctx);
    refineSearchEvidenceDigest(receipt, ctx, ["digest"]);
  }) satisfies z.ZodType<AgentCandidateSearchMaterializationReceipt>;

export const agentCandidateRunReceiptSchema = z
  .object({
    kind: z.literal("agent-candidate-run"),
    digestAlgorithm: z.literal("rfc8785-sha256"),
    bundleDigest: sha256DigestSchema,
    runCellDigest: sha256DigestSchema,
    materializationReceiptDigest: sha256DigestSchema,
    executionPlanDigest: sha256DigestSchema,
    timing: z
      .object({
        startedAtMs: z.number().int().nonnegative().safe(),
        endedAtMs: z.number().int().nonnegative().safe(),
        durationMs: z.number().int().nonnegative().safe(),
      })
      .strict(),
    steps: z.number().int().nonnegative().safe(),
    memory: agentCandidateMemoryReceiptSchema,
    trace: agentCandidateTraceEvidenceSchema,
    termination: agentCandidateTerminationSchema,
    executorCapture: agentCandidateArtifactRefSchema,
    modelSettlement: agentCandidateModelSettlementEvidenceSchema,
    taskOutcome: agentCandidateTaskOutcomeEvidenceSchema,
    graphExecution: z
      .strictObject({
        runId: z.string().min(1),
        graphDigest: sha256DigestSchema,
        invocationDigest: sha256DigestSchema,
        taskOutcomeDigest: sha256DigestSchema,
        record: agentCandidateArtifactRefSchema.refine((ref) => ref.byteLength > 0),
      })
      .optional(),
    benchmarkResult: agentCandidateBenchmarkResultEvidenceSchema,
    digest: sha256DigestSchema,
  })
  .strict()
  .superRefine((receipt, ctx) => {
    if (
      receipt.timing.endedAtMs < receipt.timing.startedAtMs ||
      receipt.timing.durationMs !==
        receipt.timing.endedAtMs - receipt.timing.startedAtMs
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["timing"],
        message: "run timing must be ordered and internally consistent",
      });
    }
    if (
      receipt.modelSettlement.material.executionPlanDigest !==
      receipt.executionPlanDigest
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["modelSettlement", "material", "executionPlanDigest"],
        message: "model settlement must bind the executed plan",
      });
    }
    for (const [index, call] of receipt.modelSettlement.material.calls.entries()) {
      if (
        call.startedAtMs < receipt.timing.startedAtMs ||
        call.endedAtMs > receipt.timing.endedAtMs
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["modelSettlement", "material", "calls", index],
          message: "model calls must occur within the recorded run",
        });
      }
    }
    if (
      receipt.benchmarkResult.material.grading.timing.startedAtMs <
      receipt.timing.endedAtMs
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["benchmarkResult", "material", "grading", "timing", "startedAtMs"],
        message: "grading must start after candidate execution ends",
      });
    }
    if (
      receipt.trace.modelCallCount !==
      receipt.modelSettlement.material.usage.modelCalls
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["trace", "modelCallCount"],
        message: "trace model-call count must match fixed run usage",
      });
    }
    if (
      receipt.taskOutcome.material.executionPlanDigest !==
      receipt.executionPlanDigest
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["taskOutcome", "material", "executionPlanDigest"],
        message: "task outcome must bind the executed plan",
      });
    }
    if (
      receipt.benchmarkResult.material.executionPlanDigest !==
      receipt.executionPlanDigest
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["benchmarkResult", "material", "executionPlanDigest"],
        message: "benchmark result must bind the executed plan",
      });
    }
    if (
      receipt.benchmarkResult.material.taskOutcomeDigest !==
      receipt.taskOutcome.digest
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["benchmarkResult", "material", "taskOutcomeDigest"],
        message: "benchmark result must bind the exact task outcome",
      });
    }
    if (
      receipt.graphExecution && receipt.graphExecution.taskOutcomeDigest !== receipt.taskOutcome.digest
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["graphExecution", "taskOutcomeDigest"],
        message: "graph execution must bind the exact task outcome",
      });
    }
    if (!isCanonicalJsonValue(receipt)) {
      ctx.addIssue({
        code: "custom",
        message: "run receipt must contain only RFC 8785 JSON values",
      });
    }
  }) satisfies z.ZodType<AgentCandidateRunReceipt>;

type MutuallyAssignable<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;

const _materializationReceiptSchemaMatchesType: MutuallyAssignable<
  z.infer<typeof agentCandidateMaterializationReceiptSchema>,
  AgentCandidateMaterializationReceipt
> = true;
const _runReceiptSchemaMatchesType: MutuallyAssignable<
  z.infer<typeof agentCandidateRunReceiptSchema>,
  AgentCandidateRunReceipt
> = true;
void _materializationReceiptSchemaMatchesType;
void _runReceiptSchemaMatchesType;
