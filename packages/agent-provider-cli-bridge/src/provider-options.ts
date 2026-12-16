import type { AgentEnvironmentCapabilities } from "@tangle-network/agent-interface/environment-provider";

/** The largest timeout or slot wait cli-bridge accepts on the wire: the Node timer ceiling. */
export const MAX_CLI_BRIDGE_TIMEOUT_MS = 2_147_483_647;

/**
 * The execution object accepted by cli-bridge's request wire contract.
 *
 * The provider forwards this object unchanged as `execution`; cli-bridge owns
 * validation, confinement resolution, and execution placement.
 */
export type CliBridgeExecution =
  | {
      kind: "host";
      jail?: {
        mode?: "off" | "write-jail" | "fs-jail";
        root?: string;
      };
      netJail?: {
        mode?: "off" | "net-jail";
        allow?: string[];
      };
      timeoutMs?: number;
      /**
       * How long a turn may wait for a host executor slot before cli-bridge answers
       * `executor_saturated` (HTTP 429). cli-bridge caps it at its own ceiling,
       * `BRIDGE_HOST_MAX_ACQUIRE_DEADLINE_MS`; without it a turn waits the Bridge
       * default, `BRIDGE_HOST_ACQUIRE_DEADLINE_MS`.
       */
      acquireTimeoutMs?: number;
    }
  | {
      kind: "sandbox";
      repoUrl?: string;
      gitRef?: string;
      capability?: string;
      ttlSeconds?: number;
      netJail?: {
        mode?: "off" | "net-jail";
        allow?: string[];
      };
      timeoutMs?: number;
    };

export interface CliBridgeProviderOptions {
  baseUrl: string;
  bearerToken?: string;
  defaultModel?: string;
  defaultMode?: "byob" | "hosted-safe" | "hosted-sandboxed";
  defaultExecution?: CliBridgeExecution;
  /** Maximum wait for response headers. Defaults to no timeout. */
  headersTimeoutMs?: number;
  /** Maximum idle time between response body chunks. Defaults to no timeout. */
  bodyTimeoutMs?: number;
  /** Maximum wait for cli-bridge to confirm cancellation. Defaults to 30 seconds. */
  cancelWaitMs?: number;
  /**
   * Close terminal native sessions created by this environment when its owner destroys it.
   * For a private Bridge whose caller exclusively owns the sessions. By default native
   * sessions stay open for a later turn, including after environment destruction.
   */
  closeNativeSessionsOnDestroy?: boolean;
  /**
   * Who answers a retained harness's permission prompts. `unattended-allow` makes cli-bridge
   * answer each one with allow, which is what a one-shot unattended turn already runs with;
   * `unattended-deny` refuses each. Default `interactive`: prompts go to the caller, so a consumer
   * that never answers interactions (graph runs, lanes, boxes) should set `unattended-allow`.
   */
  interactionPolicy?: "interactive" | "unattended-allow" | "unattended-deny";
  /**
   * Offer the Bridge's terminal sessions: the runner's own terminal UI in a pseudo-terminal the
   * Bridge keeps. When true, the provider also reads `GET /v1/interactive` wherever it resolves
   * a capability document, and publishes `interactiveAgent` (with `startInteractive` and
   * `interactive` on the environment) when the Bridge serves the terminal routes and the
   * environment's runner is installed there. Default false: no request to that path is made,
   * since a Bridge without the routes, or a caller's `fetch`, may refuse a path it does not know.
   */
  interactiveAgent?: boolean;
  fetch?: typeof fetch;
  name?: string;
  capabilities?: AgentEnvironmentCapabilities;
}

export function assertCliBridgeProviderOptions(options: CliBridgeProviderOptions): void {
  assertTimeout(options.headersTimeoutMs, "headersTimeoutMs");
  assertTimeout(options.bodyTimeoutMs, "bodyTimeoutMs");
  assertTimeout(options.cancelWaitMs, "cancelWaitMs");
}

function assertTimeout(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
    throw new Error(`createCliBridgeProvider ${name} must be a non-negative integer`);
  }
  if (value !== undefined && value > MAX_CLI_BRIDGE_TIMEOUT_MS) {
    throw new Error(
      `createCliBridgeProvider ${name} must be no greater than ${MAX_CLI_BRIDGE_TIMEOUT_MS}`,
    );
  }
}
