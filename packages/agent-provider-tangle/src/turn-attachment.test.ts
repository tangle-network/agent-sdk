import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { InputPart } from "@tangle-network/agent-interface";
import { createTangleProvider } from "./index.js";
import { tangleTurnPrompt } from "./tangle-turn-attachments.js";
import type { SandboxInstanceLike } from "./tangle-types.js";
import { retainedDeployment, retainedSessionHandle } from "./retained-control-test-helpers.js";

describe("Tangle attachment delivery", () => {
  it("forwards a remote file URL without reading a host fallback path", async () => {
    const read = vi.fn();
    const prompt = tangleTurnPrompt({ id: "sbx-url", async *streamPrompt() {} }, read);
    const url = "https://example.org/files/notes.txt?version=2";
    expect(await prompt({ parts: [{ type: "file", url, path: "/caller/other.txt" }] }))
      .toEqual([{ type: "file", filename: "notes.txt", url }]);
    expect(read).not.toHaveBeenCalled();
  });

  it("uploads the selected bytes before dispatch and sends a short file URL", async () => {
    const bytes = Buffer.alloc(1024 * 1024 + 5, 31);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const uploads: string[] = [];
    let sent: string | InputPart[] | undefined;
    const fs = {
      stat: vi.fn(), readBatch: vi.fn(), write: vi.fn(),
      async uploadData(path: string, body: Uint8Array) {
        expect(Buffer.from(body)).toEqual(bytes);
        uploads.push(path);
        return { path, size: body.byteLength, hash: digest };
      },
    };
    const box: SandboxInstanceLike = retainedDeployment({
      id: "sbx-input", async *streamPrompt() {}, fs, session: retainedSessionHandle,
      async dispatchPrompt(message, options) {
        sent = message;
        return { sessionId: options?.sessionId, executionId: options?.executionId,
          runControlRef: options?.runControlRef, status: "running", dispatched: true, alreadyExisted: false };
      },
    });
    const source = { readTurnAttachment: (sha256: string) => {
      expect(sha256).toBe(digest);
      return bytes;
    } };
    let acceptsFile = true;
    const provider = createTangleProvider({ ...source, client: {
      create: async () => box, get: async () => box,
      getBackend: async (type) => ({
        type, name: type, description: "", callerCredentialOnly: false,
        capabilities: { streaming: true, toolUse: true, reasoning: true, multimodal: false,
          imageInput: false, contextWindow: 10, mcp: false, sessions: true,
          configurable: false, interactions: [], executionCorrelation: false, fileInput: acceptsFile },
      }),
    } });
    const environment = await provider.create({ profile: { name: "worker" } });
    await environment.dispatch!({
      parts: [{ type: "file", filename: "notes.txt", mediaType: "text/plain", url: `urn:sha256:${digest}` }],
      sessionId: "session-input", turnId: "turn-input", detach: true,
    });
    acceptsFile = false;
    const unsupported = await provider.create({ profile: { name: "worker" } });
    await expect(unsupported.dispatch!({
      parts: [{ type: "file", filename: "notes.txt", url: `urn:sha256:${digest}` }],
      sessionId: "session-refused", turnId: "turn-refused", detach: true,
    })).rejects.toThrow("no longer accepts file attachments");
    expect(uploads).toHaveLength(1);
    expect(sent).toEqual([{ type: "file", filename: "notes.txt", mediaType: "text/plain", url: new URL(uploads[0]!, "file:///").href }]);
  });
});
