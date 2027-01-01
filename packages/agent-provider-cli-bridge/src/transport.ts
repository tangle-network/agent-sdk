import { EnvironmentProviderError } from "@tangle-network/agent-interface/environment-provider";
import { Agent, fetch as undiciFetch } from "undici";
import type { CliBridgeProviderOptions } from "./provider-options.js";

export const MAX_CLI_BRIDGE_CONTROL_RESPONSE_BYTES = 64 * 1024;
export const MAX_CLI_BRIDGE_RESULT_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface CliBridgeTransport {
  fetch(input: string, init: CliBridgeRequest): Promise<CliBridgeResponse>;
  close(): Promise<void>;
}

export interface CliBridgeRequest {
  /** `DELETE` is the Bridge's stop of a terminal session; every other write is a `POST`. */
  method: "GET" | "POST" | "DELETE";
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface CliBridgeResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: AsyncIterable<Uint8Array> | null;
  readonly headers: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
}

/** Settle a request sent with `redirect: "error"`, naming a refused redirect instead of fetch's bare "fetch failed". */
export async function refusingRedirects<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    // The cause undici and Node's fetch give a redirect they were told to refuse.
    if (error instanceof TypeError && error.cause instanceof Error && error.cause.message === "unexpected redirect") {
      throw new EnvironmentProviderError(
        "invalid_input",
        "the Bridge's address answered with a redirect, such as a sign-in page or a move to https; requests to a Bridge or a box do not follow redirects",
        { path: "baseUrl", cause: error },
      );
    }
    throw error;
  }
}

export function createCliBridgeTransport(
  options: CliBridgeProviderOptions,
): CliBridgeTransport {
  if (options.fetch) {
    const fetch = options.fetch;
    return {
      fetch: (input, init) => refusingRedirects(fetch(input, { ...init, redirect: "error" })),
      close: async () => {},
    };
  }
  const dispatcher = new Agent({
    headersTimeout: options.headersTimeoutMs ?? 0,
    bodyTimeout: options.bodyTimeoutMs ?? 0,
  });
  return {
    fetch: (input, init) =>
      refusingRedirects(undiciFetch(input, {
        ...init,
        redirect: "error",
        dispatcher,
      })),
    close: async () => {
      await dispatcher.close();
    },
  };
}

export function requestHeaders(options: CliBridgeProviderOptions): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(options.bearerToken ? { authorization: `Bearer ${options.bearerToken}` } : {}),
  };
}

export function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export async function readBoundedCliBridgeResponse(
  response: CliBridgeResponse,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  if (response.body === null) return "";
  const iterator = response.body[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise === undefined) {
      closePromise = (async () => {
        await iterator.return?.();
      })();
    }
    return closePromise;
  };
  try {
    while (true) {
      const next = await nextCliBridgeResponseChunk(iterator, signal, close);
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maxBytes) {
        throw new Error(`cli-bridge response exceeded ${maxBytes} bytes`);
      }
      chunks.push(decoder.decode(next.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    if (signal?.aborted) {
      void close().catch(() => {});
    } else {
      await close();
    }
  }
}

function nextCliBridgeResponseChunk(
  iterator: AsyncIterator<Uint8Array>,
  signal: AbortSignal | undefined,
  close: () => Promise<void>,
): Promise<IteratorResult<Uint8Array>> {
  if (signal === undefined) return iterator.next();
  if (signal.aborted) {
    void close().catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = (): void => {
      finish(() => reject(signal.reason));
      void close().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    let next: Promise<IteratorResult<Uint8Array>>;
    try {
      next = Promise.resolve(iterator.next());
    } catch (error) {
      finish(() => reject(error));
      return;
    }
    if (settled) return;
    void next.then(
      (result) => finish(() => resolve(result)),
      (error) => finish(() => reject(error)),
    );
  });
}
