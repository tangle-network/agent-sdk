import type { HarnessType } from "@tangle-network/agent-interface";
import type {
  AgentEnvironment,
  AgentEnvironmentProvider,
  CreateAgentEnvironmentInput,
} from "@tangle-network/agent-interface/environment-provider";
import { newRunTag, RUN_TAG_KEY } from "./context.js";
import { missingCredential } from "./run.js";
import { describeError, finalText, observeTurn, terminalStatus, turnOutcome, waitMs } from "./turns.js";

export interface LiveModelRouteConformanceOptions {
  /** Provider name for the report. */
  name: string;
  /** Environment variable names the run needs. The first one missing skips the run as `no credential: <NAME>`. */
  credentials: readonly string[];
  /** Where credentials are read from. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  createProvider(): AgentEnvironmentProvider | Promise<AgentEnvironmentProvider>;
  /** Every harness the deployment runs. Each must reach the model API with the same id. */
  harnesses: readonly HarnessType[];
  /** `profile.model.provider`: the name a caller qualifies model ids with, for example `tangle-router`. */
  modelProvider: string;
  /** The id the model API knows, for example `fireworks/glm-5p3`. The key should allow this spelling only. */
  model: string;
  /** Fields every create carries, for example `egress` or `resources`. */
  createInput?: Partial<CreateAgentEnvironmentInput>;
  log?(line: string): void;
}

export interface LiveModelRouteResult {
  harness: HarnessType;
  /** `pass`: a turn with the provider-qualified id completed with an answer. */
  status: "pass" | "fail" | "skip";
  detail: string;
  /** The environment the probe created, when create succeeded. */
  environmentId?: string;
  /** True once `destroy` returned for that environment. A false value names a survivor to delete. */
  destroyed?: boolean;
}

export interface LiveModelRouteReport {
  provider: string;
  runTag: string;
  /** The id every probe profile declared: `<modelProvider>/<model>`. */
  declared: string;
  startedAt: string;
  finishedAt: string;
  /** Set when the whole run was skipped, for example `no credential: TANGLE_API_KEY`. */
  skipped?: string;
  results: LiveModelRouteResult[];
  /**
   * Environments tagged with this run that the vendor still listed as live 90 s after the last
   * destroy. Each was destroyed again. Absent when the provider has no `list` to read them with.
   */
  survivors?: string[];
}

/**
 * MOD-1 across harnesses: a profile whose model id carries `profile.model.provider` as a prefix
 * runs on every harness. The caller's provider name is a namespace of the profile, not of the
 * model API, so a harness that sends the prefixed id is refused by a key that allows the bare one.
 *
 * One environment and one short turn per harness, in order. Every environment is destroyed
 * before the next starts, and the report names each id with whether its destroy returned. The run
 * ends by listing its own tag on the vendor side and names anything still live.
 */
export async function runLiveModelRouteConformance(
  options: LiveModelRouteConformanceOptions,
): Promise<LiveModelRouteReport> {
  const startedAt = new Date().toISOString();
  const runTag = newRunTag();
  const declared = `${options.modelProvider}/${options.model}`;
  const base = { provider: options.name, runTag, declared, startedAt };
  const absent = missingCredential(options);
  if (absent !== undefined) {
    const skipped = `no credential: ${absent}`;
    return {
      ...base,
      finishedAt: new Date().toISOString(),
      skipped,
      results: options.harnesses.map((harness) => ({ harness, status: "skip", detail: skipped })),
    };
  }
  const log = options.log ?? (() => undefined);
  const provider = await options.createProvider();
  const results: LiveModelRouteResult[] = [];
  for (const harness of options.harnesses) {
    let environment: AgentEnvironment | undefined;
    let result: LiveModelRouteResult;
    try {
      environment = await provider.create({
        profile: {
          name: `live-model-route-${runTag}-${harness}`,
          description: "Live model-route conformance probe",
          harness,
          model: { provider: options.modelProvider, default: declared },
        },
        name: `${runTag}-${harness}`,
        ...(options.createInput ?? {}),
        metadata: {
          ...((options.createInput?.metadata as Record<string, unknown> | undefined) ?? {}),
          [RUN_TAG_KEY]: runTag,
          "conformance-case": `model-route-${harness}`,
        },
      });
      log(`${harness}: created ${environment.id}`);
      const turn = await observeTurn(environment, { prompt: "Reply with exactly the word PONG and nothing else." });
      const outcome = turnOutcome(turn);
      const answer = finalText(turn).trim();
      // What the stream said when it failed, as the provider reported it: adapters name the cause in different fields.
      const failed = turn.terminals.filter((event) => terminalStatus(event) === "failed").at(-1);
      const failure = turn.error !== undefined
        ? describeError(turn.error)
        : failed === undefined
          ? undefined
          : `${failed.type} ${JSON.stringify(failed.data)}`;
      const completed = turn.error === undefined && outcome === "completed" && answer.length > 0;
      result = {
        harness,
        status: completed ? "pass" : "fail",
        detail: completed
          ? `${declared} completed a turn in ${turn.durationMs} ms (answer ${JSON.stringify(answer.slice(0, 40))})`
          : `${declared} did not complete a turn: outcome ${outcome}${failure === undefined ? "" : `, ${failure.slice(0, 600)}`}`,
      };
    } catch (error) {
      result = { harness, status: "fail", detail: `${declared} could not start a turn: ${describeError(error)}` };
    }
    if (environment !== undefined) {
      result.environmentId = environment.id;
      try {
        await environment.destroy?.();
        result.destroyed = environment.destroy !== undefined;
      } catch (error) {
        result.destroyed = false;
        log(`${harness}: destroy of ${environment.id} threw: ${describeError(error)}`);
      }
    }
    log(`${harness}: ${result.status} ${result.detail}`);
    results.push(result);
  }
  const survivors = await sweepRun(provider, runTag, log);
  return { ...base, finishedAt: new Date().toISOString(), results, ...(survivors === undefined ? {} : { survivors }) };
}

/** Read this run's environments from the vendor side, wait for them to go, and destroy any that stay. */
async function sweepRun(
  provider: AgentEnvironmentProvider,
  runTag: string,
  log: (line: string) => void,
): Promise<string[] | undefined> {
  if (typeof provider.list !== "function") return undefined;
  const live = async (): Promise<string[]> =>
    (await provider.list!({ metadata: { [RUN_TAG_KEY]: runTag } }))
      .filter((entry) => entry.status !== "stopped" && entry.status !== "expired")
      .map((entry) => entry.id);
  const deadline = Date.now() + 90_000;
  let survivors = await live();
  while (survivors.length > 0 && Date.now() < deadline) {
    await waitMs(3_000);
    survivors = await live();
  }
  for (const id of survivors) {
    log(`survivor ${id}: destroying`);
    const environment = await provider.get?.(id).catch(() => null);
    await environment?.destroy?.().catch((error: unknown) => log(`survivor ${id}: destroy threw: ${describeError(error)}`));
  }
  return survivors;
}

export function formatLiveModelRouteReport(report: LiveModelRouteReport): string {
  const lines = [
    `live model-route conformance (MOD-1): ${report.provider}, declared ${report.declared}, run ${report.runTag}`,
  ];
  if (report.skipped !== undefined) lines.push(`SKIPPED: ${report.skipped}`);
  for (const result of report.results) {
    const environment = result.environmentId === undefined
      ? ""
      : ` [environment ${result.environmentId} ${result.destroyed ? "destroyed" : "NOT destroyed"}]`;
    lines.push(`${result.status.toUpperCase().padEnd(5)} ${result.harness.padEnd(12)} ${result.detail}${environment}`);
  }
  if (report.survivors === undefined) lines.push("LEAKS  not read: the provider has no list");
  else lines.push(report.survivors.length === 0 ? "LEAKS  none: no environment of this run is still listed as live" : `LEAKS  ${report.survivors.join(", ")}`);
  return lines.join("\n");
}
