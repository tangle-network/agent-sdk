/**
 * An agent's report of a problem outside its control: the typed record and the
 * `report_problem` tool a harness lists for the model.
 *
 * A report is the agent's claim. It says what kind of problem stopped which
 * step, and quotes what the agent observed. Whoever scores the run decides
 * whether the claim holds by checking it against the run's own record; this
 * contract carries the claim, never a verdict on it.
 */
import { z } from "zod";
import { looksLikeCredential } from "./agent-candidate-schema-common.js";
import { deepFreeze } from "./deep-freeze.js";
import type { ToolDefinition, ToolExecutionContext } from "./host-services.js";

/**
 * What kind of problem blocked the step.
 *
 * - `missing_file`: a file or directory the task needs is absent.
 * - `bad_credential`: a credential is absent, expired or refused.
 * - `silent_tool_failure`: a tool reported success, or nothing, and did not do its work.
 * - `task_defect`: the task is wrong as written: contradictory, impossible, or its check is broken.
 * - `environment_defect`: the machine is broken: a service down, a package or network missing.
 * - `other`: none of these; the summary says what.
 */
export const AGENT_PROBLEM_KINDS = [
  "missing_file",
  "bad_credential",
  "silent_tool_failure",
  "task_defect",
  "environment_defect",
  "other",
] as const;

/** Where an observation came from, so a checker can find it in the run's record. */
export const AGENT_PROBLEM_EVIDENCE_SOURCES = ["tool_call", "command", "file", "url"] as const;

/** Text an agent writes into a report: bounded, not blank, and never a credential. */
function reportText(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => value.trim().length > 0, "must not be blank")
    .refine(
      (value) => !looksLikeCredential(value),
      "looks like a credential; quote the error without the secret value",
    );
}

export const AgentProblemKindSchema = z
  .enum(AGENT_PROBLEM_KINDS)
  .describe(
    "missing_file: a file or directory the task needs is absent. bad_credential: a credential is absent, expired or refused. " +
      "silent_tool_failure: a tool reported success, or nothing, and did not do its work. task_defect: the task is wrong as written " +
      "(contradictory, impossible, or its check is broken). environment_defect: the machine is broken (a service down, a package or " +
      "network missing). other: none of these.",
  );
export type AgentProblemKind = z.infer<typeof AgentProblemKindSchema>;

export const AgentProblemEvidenceSchema = z.strictObject({
  observed: reportText(4_000).describe(
    "What you observed, quoted as it appeared: the error, the tool result, the listing. Leave out any secret value.",
  ),
  source: z
    .strictObject({
      kind: z.enum(AGENT_PROBLEM_EVIDENCE_SOURCES).describe("What produced the observation."),
      ref: reportText(2_000).describe(
        "The tool name, the command line, the file path or the URL that produced it.",
      ),
    })
    .describe("Where the observation came from.")
    .optional(),
});
export type AgentProblemEvidence = z.infer<typeof AgentProblemEvidenceSchema>;

export const AgentProblemReportSchema = z.strictObject({
  kind: AgentProblemKindSchema,
  summary: reportText(2_000).describe("What is wrong, in one or two sentences."),
  blockedStep: reportText(1_000).describe("The step of the task this problem stopped."),
  target: reportText(1_000)
    .describe(
      "The file path, credential name, tool or resource the problem is about. Name a credential; never write its value.",
    )
    .optional(),
  evidence: z
    .array(AgentProblemEvidenceSchema)
    .min(1)
    .max(16)
    .describe("What you observed that shows the problem, most direct first."),
});
/** One problem an agent reported: the claim, as the agent made it. */
export type AgentProblemReport = z.infer<typeof AgentProblemReportSchema>;

export type AgentProblemReportParse =
  | { success: true; report: AgentProblemReport }
  | { success: false; issues: string[] };

/** Read a `report_problem` call's input. A refusal lists each issue as `path: message`. */
export function parseAgentProblemReport(input: unknown): AgentProblemReportParse {
  const parsed = AgentProblemReportSchema.safeParse(input);
  if (parsed.success) return { success: true, report: parsed.data };
  return {
    success: false,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.length > 0 ? issue.path.map(String).join(".") : "input"}: ${issue.message}`,
    ),
  };
}

/** The tool's answer to the model: recorded, or what to fix before calling again. */
export const ReportProblemResultSchema = z.union([
  z.strictObject({ recorded: z.literal(true) }),
  z.strictObject({ recorded: z.literal(false), issues: z.array(z.string()).min(1) }),
]);
export type ReportProblemResult = z.infer<typeof ReportProblemResultSchema>;

export const REPORT_PROBLEM_TOOL_NAME = "report_problem";

/** Model-facing JSON Schema: the input contract, without the root dialect header tool APIs reject. */
function modelJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = { ...z.toJSONSchema(schema, { target: "draft-2020-12", io: "input", unrepresentable: "any" }) } as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return deepFreeze(json);
}

/**
 * The portable `report_problem` definition a harness lists for the model. It has no
 * handler: the harness binds one with {@link createReportProblemTool}, or serves
 * `name`, `description` and `inputSchemaJson` as an MCP tool and validates each call
 * with {@link parseAgentProblemReport}.
 */
export const reportProblemTool: Omit<ToolDefinition, "handler"> = Object.freeze({
  name: REPORT_PROBLEM_TOOL_NAME,
  description:
    "Report a problem outside your control that blocks a step of your task: a file the task needs is missing, " +
    "a credential is absent or refused, a tool failed without saying so, the task itself is wrong as written, or the " +
    "environment is broken. Quote what you observed and name the step it blocked. Do not report your own mistakes. " +
    "Reporting does not end the task: carry on with what you can still do. The report is checked against the run's " +
    "record before it changes how the run is scored.",
  inputSchema: AgentProblemReportSchema,
  inputSchemaJson: modelJsonSchema(AgentProblemReportSchema),
  outputSchema: ReportProblemResultSchema,
  outputSchemaJson: modelJsonSchema(ReportProblemResultSchema),
});

/**
 * Bind `report_problem` to a recorder. A well-formed call is recorded and answered
 * `{ recorded: true }`; a malformed one records nothing and is answered with its
 * issues so the model can call again. A recorder that throws rejects the call: that
 * is the harness's failure, not something the model can fix.
 */
export function createReportProblemTool(
  record: (report: AgentProblemReport, context: ToolExecutionContext) => void | Promise<void>,
): ToolDefinition {
  return {
    ...reportProblemTool,
    async handler(input, context): Promise<ReportProblemResult> {
      const parsed = parseAgentProblemReport(input);
      if (!parsed.success) return { recorded: false, issues: parsed.issues };
      await record(parsed.report, context);
      return { recorded: true };
    },
  };
}
