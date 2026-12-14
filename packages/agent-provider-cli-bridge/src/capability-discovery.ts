import {
  AgentEnvironmentCapabilitiesSchema,
  type AgentEnvironmentCapabilities,
} from "@tangle-network/agent-interface/environment-provider";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import {
  supportsCliBridgeNativeContinuation,
  supportsCliBridgeNativeInteractions,
} from "./retained-native.js";
import {
  createCliBridgeTransport,
  MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";

/** Read the retained contract from the exact Bridge model route. */
export async function discoverCliBridgeCapabilities(
  options: CliBridgeProviderOptions,
  model: string,
): Promise<AgentEnvironmentCapabilities> {
  const transport = createCliBridgeTransport(options);
  try {
    const response = await transport.fetch(
      `${trimSlash(options.baseUrl)}/v1/capabilities?model=${encodeURIComponent(model)}`,
      {
        method: "GET",
        headers: { ...requestHeaders(options), "X-Tangle-Tool-Choice": "none" },
      },
    );
    const responseText = await readBoundedCliBridgeResponse(
      response,
      MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES,
    );
    if (!response.ok) {
      throw new Error(
        `cli-bridge capability discovery returned HTTP ${response.status}: ${responseText}`,
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(responseText);
    } catch (error) {
      throw new Error("cli-bridge capability discovery returned invalid JSON", { cause: error });
    }
    const parsed = parseReportedCapabilities(value);
    if (!parsed.success) {
      throw new Error("cli-bridge capability discovery returned an invalid capability document", {
        cause: parsed.error,
      });
    }
    return parsed.data as AgentEnvironmentCapabilities;
  } finally {
    await transport.close();
  }
}

/**
 * Validate every known key strictly, and drop keys a newer Bridge added that this reader does
 * not know. An absent key means unsupported, so a dropped key can only narrow what is reported.
 */
function parseReportedCapabilities(value: unknown) {
  const parsed = AgentEnvironmentCapabilitiesSchema.safeParse(value);
  let dropped = false;
  for (const issue of parsed.error?.issues ?? []) {
    if (issue.code !== "unrecognized_keys") continue;
    let owner = value as Record<PropertyKey, unknown>;
    for (const key of issue.path) owner = owner[key] as Record<PropertyKey, unknown>;
    for (const key of issue.keys) delete owner[key];
    dropped = true;
  }
  return dropped ? AgentEnvironmentCapabilitiesSchema.safeParse(value) : parsed;
}

/** Share concurrent readiness requests without retaining stale model truth. */
export function cachedCliBridgeCapabilityDiscovery(
  options: CliBridgeProviderOptions,
): (model: string) => Promise<AgentEnvironmentCapabilities> {
  const cache = new Map<string, Promise<AgentEnvironmentCapabilities>>();
  return (model) => {
    const existing = cache.get(model);
    if (existing) return existing;
    const pending = discoverCliBridgeCapabilities(options, model);
    cache.set(model, pending);
    void pending.finally(() => {
      if (cache.get(model) === pending) cache.delete(model);
    }).catch(() => {});
    return pending;
  };
}

/**
 * Publish only operations implemented by this adapter and proved by Bridge.
 *
 * Bridge owns backend truth. This provider owns its HTTP adapter and local
 * observation surfaces. A remote capability cannot create a provider method.
 *
 * The native session operations (same-session continuation, interactions, steering) are one
 * HTTP adapter for every runner, so the reported document alone decides them. The adapter
 * document still bounds every flag whose method this provider may lack.
 */
export function narrowCliBridgeCapabilities(
  adapter: AgentEnvironmentCapabilities,
  reported: AgentEnvironmentCapabilities,
  options: { preserveAdapterObservation?: boolean } = {},
): AgentEnvironmentCapabilities {
  const streaming = {
    live: adapter.streaming.live && reported.streaming.live,
    replay: adapter.streaming.replay && reported.streaming.replay,
    detach: adapter.streaming.detach && reported.streaming.detach,
    turnIdempotency:
      adapter.streaming.turnIdempotency && reported.streaming.turnIdempotency,
  };
  const nativeContinuation =
    adapter.sessions.continue && supportsCliBridgeNativeContinuation(reported)
      ? {
          atomicBoundary: true,
          requestIdempotency: true,
          ...(reported.nativeContinuation?.admissionControl === true
            ? { admissionControl: true }
            : {}),
        }
      : undefined;
  const contextTransfer =
    adapter.contextTransfer?.freshSession === true &&
    adapter.contextTransfer.requestIdempotency === true &&
    adapter.contextTransfer.lookup === true &&
    reported.contextTransfer?.freshSession === true &&
    reported.contextTransfer.requestIdempotency === true &&
    reported.contextTransfer.lookup === true
      ? {
          freshSession: true,
          requestIdempotency: true,
          lookup: true,
          ...(adapter.contextTransfer.attach === true && reported.contextTransfer.attach === true
            ? { attach: true } : {}),
        }
      : undefined;
  const sessions = {
    continue: adapter.sessions.continue && reported.sessions.continue,
    // The Bridge can list and inspect sessions, but this adapter exposes neither method.
    list: false,
    messages: false,
    // `provider.runnerCommands` reads the list the same way for every runner, so the Bridge's
    // word decides. A Bridge that does not say leaves the key out, and a caller asks the route.
    ...(typeof reported.sessions.commands === "boolean"
      ? { commands: reported.sessions.commands }
      : {}),
  };
  const retainedControl =
    supportsRetainedControl(adapter) &&
    supportsRetainedControl(reported)
      ? {
          exactRunIdentity: true,
          resultIdentity: true,
          eventIdentity: true,
          cancellationIdempotency: true,
          ...(adapter.retainedControl?.toolChoiceNone && reported.retainedControl?.toolChoiceNone
            ? { toolChoiceNone: true as const } : {}),
        }
      : undefined;
  // The kinds, answer fields and scopes are the Bridge's: the responder forwards any canonical
  // response command, so a kind the Bridge starts to advertise needs no change here.
  const interactions =
    retainedControl !== undefined &&
    nativeContinuation !== undefined &&
    supportsCliBridgeNativeInteractions(reported)
      ? reported.interactions
      : undefined;
  const observation = options.preserveAdapterObservation
    ? adapter.observation
    : intersectObservation(adapter.observation, reported.observation);
  const candidate = {
    profile: {
      namedProfiles: adapter.profile.namedProfiles && reported.profile.namedProfiles,
      systemPrompt: {
        replace: adapter.profile.systemPrompt.replace && reported.profile.systemPrompt.replace,
        append: adapter.profile.systemPrompt.append && reported.profile.systemPrompt.append,
      },
      instructions: adapter.profile.instructions && reported.profile.instructions,
      tools: adapter.profile.tools && reported.profile.tools,
      permissions: adapter.profile.permissions && reported.profile.permissions,
      mcp: adapter.profile.mcp && reported.profile.mcp,
      subagents: adapter.profile.subagents && reported.profile.subagents,
      resources: {
        files: adapter.profile.resources.files && reported.profile.resources.files,
        instructions:
          adapter.profile.resources.instructions && reported.profile.resources.instructions,
        tools:
          adapter.profile.resources.tools === true && reported.profile.resources.tools === true,
        skills:
          adapter.profile.resources.skills === true && reported.profile.resources.skills === true,
        agents:
          adapter.profile.resources.agents === true && reported.profile.resources.agents === true,
        commands:
          adapter.profile.resources.commands === true && reported.profile.resources.commands === true,
      },
      hooks: adapter.profile.hooks === true && reported.profile.hooks === true,
      modes: adapter.profile.modes === true && reported.profile.modes === true,
      runtimeUpdate: adapter.profile.runtimeUpdate && reported.profile.runtimeUpdate,
      // AgentEnvironmentProvider has no profile validator, even when Bridge does.
      validation: false,
      ...intersectExtensions(adapter.profile.extensions, reported.profile.extensions),
    },
    streaming,
    sessions,
    ...(retainedControl === undefined ? {} : { retainedControl }),
    ...(nativeContinuation === undefined ? {} : { nativeContinuation }),
    ...(contextTransfer === undefined ? {} : { contextTransfer }),
    ...(interactions === undefined ? {} : { interactions }),
    // Parts travel to the Bridge unchanged, so how the runner takes them is the Bridge's to say.
    ...(reported.turnInput === undefined ? {} : { turnInput: { image: reported.turnInput.image } }),
    ...(retainedControl !== undefined &&
      adapter.structuredOutput?.jsonSchema === true &&
      reported.structuredOutput?.jsonSchema === true
      ? { structuredOutput: { jsonSchema: true } }
      : {}),
    // Remote workspace support cannot create absent adapter methods.
    workspace: {
      read: false,
      write: false,
      exec: false,
      git: false,
      upload: false,
      download: false,
      // Host cwd support belongs to this adapter's process transport. The
      // remote backend document does not own or describe that path.
      ...(adapter.workspace.cwdBases === undefined
        ? {}
        : { cwdBases: adapter.workspace.cwdBases }),
    },
    branching: { checkpoint: false, fork: false },
    placement: adapter.placement && reported.placement,
    usage: adapter.usage && reported.usage,
    confidential: adapter.confidential && reported.confidential,
    // Bridge discovery documents carry no create block, so they cannot deny
    // the create inputs this adapter forwards (wire.ts runtime_attachments).
    ...(adapter.create === undefined ? {} : { create: adapter.create }),
    // Observation is measured by this adapter, not by the remote backend document.
    ...(observation === undefined ? {} : { observation }),
  };
  return AgentEnvironmentCapabilitiesSchema.parse(candidate) as AgentEnvironmentCapabilities;
}

function intersectObservation(
  adapter: AgentEnvironmentCapabilities["observation"],
  reported: AgentEnvironmentCapabilities["observation"],
): AgentEnvironmentCapabilities["observation"] {
  if (adapter === undefined || reported === undefined) return undefined;
  return {
    identity: adapter.identity && reported.identity,
    lifecycle: adapter.lifecycle && reported.lifecycle,
    endpoint: adapter.endpoint && reported.endpoint,
    placement: adapter.placement && reported.placement,
    resources: adapter.resources && reported.resources,
    resourceUse: adapter.resourceUse && reported.resourceUse,
    modelUsage: adapter.modelUsage && reported.modelUsage,
    computeBilling: adapter.computeBilling && reported.computeBilling,
    accountUsage: adapter.accountUsage && reported.accountUsage,
  };
}

function supportsRetainedControl(capabilities: AgentEnvironmentCapabilities): boolean {
  const retained = capabilities.retainedControl;
  return Boolean(
    retained?.exactRunIdentity &&
      retained.resultIdentity &&
      retained.eventIdentity &&
      retained.cancellationIdempotency &&
      capabilities.streaming.replay &&
      capabilities.streaming.detach &&
      capabilities.streaming.turnIdempotency &&
      capabilities.sessions.continue,
  );
}

function intersectExtensions(
  adapter: readonly string[] | undefined,
  reported: readonly string[] | undefined,
): { extensions?: string[] } {
  if (adapter === undefined || reported === undefined) return {};
  const allowed = new Set(reported);
  return { extensions: adapter.filter((extension) => allowed.has(extension)) };
}
