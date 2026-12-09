/** Install the real archive into a consumer and drive `report_problem` the way a harness does: list it, call it, record it. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("lists, validates and records an agent's problem report through the installed package", () => {
  const directory = mkdtempSync(join(tmpdir(), "problem-report-package-"));
  const run = (command: string, args: string[], cwd = directory) =>
    execFileSync(command, args, { cwd, encoding: "utf8", timeout: 90_000 });
  try {
    run("pnpm", ["pack", "--pack-destination", directory], resolve("."));
    const archive = readdirSync(directory).find(name => name.endsWith(".tgz"));
    if (!archive) throw new Error("The package archive was not produced");
    writeFileSync(join(directory, "package.json"), JSON.stringify({ private: true, type: "module",
      dependencies: { "@tangle-network/agent-interface": "file:" + join(directory, archive) } }));
    run("npm", ["install", "--package-lock=false", "--ignore-scripts=false"]);
    writeFileSync(join(directory, "harness.mjs"), `
import assert from 'node:assert/strict';
import {
  AGENT_PROBLEM_KINDS,
  REPORT_PROBLEM_TOOL_NAME,
  createReportProblemTool,
  parseAgentProblemReport,
  reportProblemTool,
} from '@tangle-network/agent-interface/problem-report';
import * as root from '@tangle-network/agent-interface';

assert.equal(root.createReportProblemTool, createReportProblemTool);
assert.equal(root.reportProblemTool, reportProblemTool);
assert.deepEqual([...AGENT_PROBLEM_KINDS],
  ['missing_file', 'bad_credential', 'silent_tool_failure', 'task_defect', 'environment_defect', 'other']);

// What a harness lists for the model: plain JSON, no dialect header, closed objects.
assert.equal(reportProblemTool.name, 'report_problem');
assert.equal(REPORT_PROBLEM_TOOL_NAME, 'report_problem');
assert.match(reportProblemTool.description, /blocks? a step/);
const listed = JSON.parse(JSON.stringify({
  name: reportProblemTool.name, description: reportProblemTool.description, inputSchema: reportProblemTool.inputSchemaJson,
}));
const schema = listed.inputSchema;
assert.equal(schema.$schema, undefined);
assert.equal(schema.type, 'object');
assert.equal(schema.additionalProperties, false);
assert.deepEqual([...schema.required].sort(), ['blockedStep', 'evidence', 'kind', 'summary']);
assert.deepEqual(schema.properties.kind.enum, [...AGENT_PROBLEM_KINDS]);
assert.equal(schema.properties.evidence.minItems, 1);
const evidence = schema.properties.evidence.items;
assert.equal(evidence.additionalProperties, false);
assert.deepEqual(evidence.required, ['observed']);
assert.deepEqual(evidence.properties.source.properties.kind.enum, ['tool_call', 'command', 'file', 'url']);
for (const field of ['kind', 'summary', 'blockedStep', 'target', 'evidence']) {
  assert.equal(typeof schema.properties[field].description, 'string', field + ' tells the model what to write');
}

// The harness binds the definition to its own recorder; the tool's answer goes back to the model.
const recorded = [];
const tool = createReportProblemTool((report, context) => { recorded.push({ report, context }); });
assert.equal(tool.name, 'report_problem');
assert.equal(tool.inputSchemaJson, reportProblemTool.inputSchemaJson);
const missing = {
  kind: 'missing_file',
  summary: 'The task says to total data/orders.csv; the file is not in the workspace.',
  blockedStep: 'Load the orders to compute the monthly totals',
  target: 'data/orders.csv',
  evidence: [{ observed: 'cat: data/orders.csv: No such file or directory', source: { kind: 'command', ref: 'cat data/orders.csv' } }],
};
const accepted = await tool.handler(missing, { workspaceRoot: '/work' });
assert.deepEqual(accepted, { recorded: true });
assert.deepEqual(tool.outputSchema.parse(accepted), accepted);
assert.deepEqual(recorded, [{ report: missing, context: { workspaceRoot: '/work' } }]);

// A malformed call is answered with what to fix and records nothing.
const refusals = [
  [{ ...missing, kind: 'flaky' }, /kind/],
  [{ ...missing, evidence: [] }, /evidence/],
  [{ ...missing, blockedStep: '   ' }, /blockedStep/],
  [{ ...missing, severity: 'high' }, /severity/],
  [{ ...missing, evidence: [{ observed: 'denied', source: { kind: 'log', ref: 'x' } }] }, /evidence\\.0\\.source\\.kind/],
  // A credential never enters the record: the agent is told to quote the error without it.
  [{ ...missing, kind: 'bad_credential', target: 'BILLING_API_KEY',
     evidence: [{ observed: 'HTTP 401: key sk-example-not-a-real-key-000 rejected' }] }, /credential/],
  [{ ...missing, evidence: [{ observed: '401', source: { kind: 'url', ref: 'https://user:hunter2@api.example.com/v1' } }] }, /credential/],
];
for (const [input, issue] of refusals) {
  const answer = await tool.handler(input, {});
  assert.equal(answer.recorded, false);
  assert.ok(answer.issues.some(text => issue.test(text)), JSON.stringify(answer.issues) + ' names ' + issue);
  assert.deepEqual(tool.outputSchema.parse(answer), answer);
  assert.deepEqual(parseAgentProblemReport(input), { success: false, issues: answer.issues });
}
assert.equal(recorded.length, 1);

// A report without an optional target or source, of every kind, parses unchanged.
for (const kind of AGENT_PROBLEM_KINDS) {
  const report = { kind, summary: 'The step cannot proceed.', blockedStep: 'Run the tests', evidence: [{ observed: 'exit 127' }] };
  assert.deepEqual(parseAgentProblemReport(report), { success: true, report });
}

// A recorder failure is the harness's failure, not an answer the model can fix.
const broken = createReportProblemTool(() => { throw new Error('store unavailable'); });
await assert.rejects(broken.handler(missing, {}), /store unavailable/);
console.log('installed problem-report contract PASS: listing, recording, refusals, credentials, kinds');
`);
    expect(run(process.execPath, ["./harness.mjs"])).toContain("installed problem-report contract PASS");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 120_000);
