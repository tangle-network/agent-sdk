import { writeFileSync } from "node:fs";
import type { HarnessType } from "@tangle-network/agent-interface";
import { Sandbox } from "@tangle-network/sandbox";
import { formatLiveModelRouteReport, runLiveModelRouteConformance } from "@tangle-network/agent-provider-testkit";
import { describe, expect, it } from "vitest";
import { createTangleProvider } from "./index.js";

// The id the Router knows. Run with a key whose model list names this spelling only.
const model = process.env.LIVE_MODEL_ROUTE_MODEL ?? "fireworks/glm-5p3";
const harnesses = (process.env.LIVE_MODEL_ROUTE_HARNESSES ?? "claude-code,codex,pi,opencode").split(",") as HarnessType[];
const client = () => new Sandbox({ apiKey: process.env.TANGLE_API_KEY ?? "", baseUrl: process.env.TANGLE_SANDBOX_URL ?? "https://sandbox.tangle.tools" });

describe("live model route conformance", () => {
  it("runs a tangle-router qualified model id on every harness", { timeout: 1_800_000 }, async (context) => {
    const report = await runLiveModelRouteConformance({
      name: "tangle",
      credentials: ["TANGLE_API_KEY"],
      harnesses,
      modelProvider: "tangle-router",
      model,
      createProvider: () => createTangleProvider({ client: client() }),
      log: (line) => process.stderr.write(`${line}\n`),
    });
    const artifact = process.env.LIVE_MODEL_ROUTE_ARTIFACT;
    if (artifact !== undefined && artifact !== "") writeFileSync(artifact, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${formatLiveModelRouteReport(report)}\n`);
    if (report.skipped !== undefined) context.skip(report.skipped);
    expect(report.results.filter((result) => result.status !== "pass")).toEqual([]);
    expect(report.survivors).toEqual([]);
  });
});
