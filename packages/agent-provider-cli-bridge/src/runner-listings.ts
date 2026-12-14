/**
 * Two lists the Bridge reads from the runner itself: the commands a retained session's runner
 * offers, and the sessions a runner started outside the Bridge.
 *
 * Both are the runner's own facts. The provider carries them unchanged and guesses nothing: a
 * runner that cannot list its commands has an empty list, and every other refusal keeps the
 * Bridge's code and HTTP status.
 */
import { AgentExactRunControlRefSchema } from "@tangle-network/agent-interface";
import type { CliBridgeProviderOptions } from "./provider-options.js";
import {
  createCliBridgeTransport,
  readBoundedCliBridgeResponse,
  requestHeaders,
  trimSlash,
} from "./transport.js";
import { safeJson } from "./wire.js";

const DEFAULT_LISTING_WAIT_MS = 30_000;
/** A runner may offer a few hundred commands, each with a description of up to a kilobyte. */
const MAX_LISTING_RESPONSE_BYTES = 1024 * 1024;
const MAX_REFUSAL_MESSAGE = 500;

/** One command the session's runner offers. A turn whose text starts with `/name` runs it. */
export interface CliBridgeRunnerCommand {
  /** The command's name, without its slash. */
  readonly name: string;
  readonly description?: string;
  /** The arguments the runner says the command takes. */
  readonly argumentHint?: string;
  readonly aliases?: readonly string[];
  /** Where the runner found it, such as `builtin`, `user`, `project` or `plugin`; absent when it does not say. */
  readonly source?: string;
}

export interface CliBridgeRunnerCommandsInput {
  /** The session whose runner is asked: the id its turns were dispatched with. */
  readonly sessionId: string;
  readonly signal?: AbortSignal;
}

/** One session the runner started itself, outside the Bridge. */
export interface CliBridgeNativeSessionEntry {
  /** The runner's own session id. A create with `providerOptions.nativeSessionId` set to it continues the session. */
  readonly id: string;
  readonly cwd: string | null;
  /** When the runner last wrote the session, as an ISO 8601 time. */
  readonly updatedAt: string;
  /** The first line of the session's first prompt. */
  readonly title?: string;
}

export interface CliBridgeNativeSessionsInput {
  /** The absolute working directory the sessions were started in. */
  readonly cwd: string;
  /** The Bridge model route whose runner is asked. The provider's `defaultModel` when omitted. */
  readonly model?: string;
  /** At most this many, newest first. The Bridge answers 20 when omitted and never more than 100. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** A list the Bridge refused, or answered in a shape this provider does not read. */
export class CliBridgeListingError extends Error {
  /** The Bridge's own code, such as `capability_denied` or `invalid_state`; `invalid_response` is this provider's. */
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "CliBridgeListingError";
    this.code = code;
    this.status = status;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface ListingAnswer {
  readonly status: number;
  /** The Bridge's error code; undefined when the answer carries no error the Bridge wrote. */
  readonly code?: string;
  readonly message?: string;
  readonly rows?: readonly unknown[];
}

async function readListing(
  options: CliBridgeProviderOptions,
  path: string,
  signal: AbortSignal | undefined,
): Promise<ListingAnswer> {
  const timeoutSignal = AbortSignal.timeout(options.cancelWaitMs ?? DEFAULT_LISTING_WAIT_MS);
  const operationSignal = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);
  operationSignal.throwIfAborted();
  const transport = createCliBridgeTransport(options);
  try {
    const response = await transport.fetch(`${trimSlash(options.baseUrl)}${path}`, {
      method: "GET",
      headers: requestHeaders(options),
      signal: operationSignal,
    });
    const body = safeJson(
      await readBoundedCliBridgeResponse(response, MAX_LISTING_RESPONSE_BYTES, operationSignal),
    );
    if (response.ok) {
      const data: unknown = body?.data;
      return { status: response.status, ...(Array.isArray(data) ? { rows: data as unknown[] } : {}) };
    }
    const error = record(body?.error);
    const code: unknown = error?.type;
    const message: unknown = error?.message;
    return {
      status: response.status,
      ...(typeof code === "string" ? { code } : {}),
      ...(typeof message === "string" ? { message } : {}),
    };
  } finally {
    await transport.close();
  }
}

function refused(what: string, answer: ListingAnswer): CliBridgeListingError {
  const detail = (answer.message ?? `HTTP ${answer.status}`).slice(0, MAX_REFUSAL_MESSAGE);
  return new CliBridgeListingError(
    answer.code ?? "http_error",
    answer.status,
    `cli-bridge ${what} refused: ${detail}`,
  );
}

function rows(what: string, answer: ListingAnswer): readonly unknown[] {
  if (answer.rows === undefined) {
    throw new CliBridgeListingError("invalid_response", answer.status, `cli-bridge ${what} returned no list`);
  }
  return answer.rows;
}

function invalidRow(what: string, status: number): CliBridgeListingError {
  return new CliBridgeListingError("invalid_response", status, `cli-bridge ${what} returned an entry this provider cannot read`);
}

/**
 * The commands the runner of one retained session offers, as the runner itself lists them.
 *
 * Empty when the session's runner cannot list its commands, and when the Bridge predates the
 * list. A session the Bridge does not hold, a closed one and a runner that failed to answer are
 * refusals, never an empty list.
 */
export async function listCliBridgeRunnerCommands(
  options: CliBridgeProviderOptions,
  input: CliBridgeRunnerCommandsInput,
): Promise<CliBridgeRunnerCommand[]> {
  const sessionId = AgentExactRunControlRefSchema.shape.sessionId.parse(input.sessionId);
  const what = "runner command list";
  const answer = await readListing(
    options,
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    input.signal,
  );
  // 501: this runner does not report its commands. A 404 the Bridge did not write is a Bridge
  // without the route, which has no list either.
  if (answer.status === 501 || (answer.status === 404 && answer.code === undefined)) return [];
  if (answer.status < 200 || answer.status >= 300) throw refused(what, answer);
  return rows(what, answer).map((row): CliBridgeRunnerCommand => {
    const command = record(row);
    const name: unknown = command?.name;
    if (!command || typeof name !== "string" || name.length === 0) throw invalidRow(what, answer.status);
    const description: unknown = command.description;
    const argumentHint: unknown = command.argumentHint;
    const source: unknown = command.source;
    const listed: unknown = command.aliases;
    const aliases = Array.isArray(listed)
      ? (listed as unknown[]).filter((alias): alias is string => typeof alias === "string")
      : [];
    return {
      name,
      ...(typeof description === "string" ? { description } : {}),
      ...(typeof argumentHint === "string" ? { argumentHint } : {}),
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(typeof source === "string" ? { source } : {}),
    };
  });
}

/**
 * The sessions a runner started itself under one working directory, newest first.
 *
 * Only a Bridge that runs with its user's own configuration lists them; every other Bridge
 * refuses with `capability_denied`, and so does a runner that cannot continue its own sessions.
 */
export async function listCliBridgeNativeSessions(
  options: CliBridgeProviderOptions,
  input: CliBridgeNativeSessionsInput,
): Promise<CliBridgeNativeSessionEntry[]> {
  const model = input.model ?? options.defaultModel;
  if (typeof model !== "string" || model.length === 0) {
    throw new Error("cli-bridge native session list needs a model route or the provider's defaultModel");
  }
  if (typeof input.cwd !== "string" || input.cwd.length === 0) {
    throw new Error("cli-bridge native session list needs the working directory the sessions were started in");
  }
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) {
    throw new Error("cli-bridge native session list limit must be a positive integer");
  }
  const query = new URLSearchParams({ model, cwd: input.cwd });
  if (input.limit !== undefined) query.set("limit", String(input.limit));
  const what = "native session list";
  const answer = await readListing(options, `/v1/native-sessions?${query.toString()}`, input.signal);
  if (answer.status < 200 || answer.status >= 300) throw refused(what, answer);
  return rows(what, answer).map((row): CliBridgeNativeSessionEntry => {
    const session = record(row);
    const id: unknown = session?.id;
    const cwd: unknown = session?.cwd;
    const updatedAt: unknown = session?.updated_at;
    const title: unknown = session?.title;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      typeof updatedAt !== "string" ||
      (cwd !== null && typeof cwd !== "string")
    ) {
      throw invalidRow(what, answer.status);
    }
    return { id, cwd, updatedAt, ...(typeof title === "string" ? { title } : {}) };
  });
}
