import type { AgentEnvironmentCapabilities } from "@tangle-network/agent-interface/environment-provider";
import {
  supportsCliBridgeNativeContinuation,
  supportsCliBridgeNativeInteractions,
  supportsCliBridgeNativeSession,
} from "./retained-native.js";

/** The controls one CLI Bridge route offers, read from its capability document. */
export interface CliBridgeControls {
  /**
   * Every turn runs in the runner's one retained process, so what the runner started in an
   * earlier turn (a background shell, loaded context) is still there. False means one process
   * per turn.
   */
  readonly retainedSession: boolean;
  /** `environment.session(id).steerRun` exists and reaches the running turn. */
  readonly steer: boolean;
  /** Interaction kinds the Bridge advertises for the route. Empty means none reach the caller. */
  readonly interactionKinds: readonly string[];
  /** Part types `AgentTurnInput.parts` carries to the Bridge unchanged. */
  readonly inputParts: readonly ("text" | "file" | "image")[];
  /** `session.continueNative` and `session.contextBoundary` exist. */
  readonly nativeContinuation: boolean;
  /** The runner's own terminal session, when the route offers one. */
  readonly terminal: AgentEnvironmentCapabilities["interactiveAgent"];
}

const INPUT_PARTS = Object.freeze(["text", "file", "image"] as const);

/**
 * Project a document from `provider.capabilities()` or `environment.capabilities` onto the
 * controls a client draws.
 *
 * The capability document has no key for steering. Steering is one operation of the Bridge's
 * native session, so it is offered exactly where the document proves that session, and each
 * flag here is true exactly when the matching optional method exists on the environment.
 */
export function cliBridgeControls(capabilities: AgentEnvironmentCapabilities): CliBridgeControls {
  const retainedSession = supportsCliBridgeNativeSession(capabilities);
  return {
    retainedSession,
    steer: retainedSession,
    interactionKinds: supportsCliBridgeNativeInteractions(capabilities)
      ? Object.freeze([...(capabilities.interactions?.kinds ?? [])])
      : Object.freeze([]),
    inputParts: INPUT_PARTS,
    nativeContinuation: supportsCliBridgeNativeContinuation(capabilities),
    terminal: capabilities.interactiveAgent,
  };
}
