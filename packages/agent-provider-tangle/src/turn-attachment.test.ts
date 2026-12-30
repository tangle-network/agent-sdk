import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { InputPart } from "@tangle-network/agent-interface";
import { createTangleProvider } from "./index.js";
import { defaultTangleSandboxCapabilities } from "./tangle-capabilities.js";
import { MAX_TANGLE_TURN_ATTACHMENT_BYTES, tangleTurnAttachmentUrl, tangleTurnPrompt } from "./tangle-turn-attachments.js";
import type { SandboxInstanceLike } from "./tangle-types.js";
import { retainedDeployment, retainedSessionHandle } from "./retained-control-test-helpers.js";

const hashUrl = (bytes: Uint8Array) => tangleTurnAttachmentUrl(createHash("sha256").update(bytes).digest("hex"));
const plainBox: SandboxInstanceLike = { id: "sbx-plain", async *streamPrompt() {} };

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
    })).rejects.toThrow("does not report that it accepts file attachments");
    expect(uploads).toHaveLength(1);
    expect(sent).toEqual([{ type: "file", filename: "notes.txt", mediaType: "text/plain", url: new URL(uploads[0]!, "file:///").href }]);
  });

  it("sends an image by hash as its own image part", async () => {
    const bytes = Buffer.from("fixture image");
    const prompt = tangleTurnPrompt(plainBox, () => bytes, ["text", "image"]);
    expect(await prompt({ parts: [{ type: "image", filename: "photo.JPG", url: hashUrl(bytes) }] })).toEqual([{
      type: "image", filename: "photo.JPG", mediaType: "image/jpeg",
      url: `data:image/jpeg;base64,${bytes.toString("base64")}`,
    }]);
  });

  it("leaves a URL part to the backend when files are not listed", async () => {
    const parts: InputPart[] = [{ type: "file", filename: "notes.txt", url: "data:text/plain;base64,bm90ZXM=" }];
    expect(await tangleTurnPrompt(plainBox, undefined, ["text"])({ parts })).toEqual(parts);
  });

  it("refuses a file by hash when a custom capability document omits turnInput", async () => {
    const { turnInput: _omitted, ...capabilities } = defaultTangleSandboxCapabilities();
    const read = vi.fn(() => Buffer.alloc(1024 * 1024, 5));
    const uploadData = vi.fn();
    const dispatchPrompt = vi.fn();
    const box = retainedDeployment({
      id: "sbx-custom", async *streamPrompt() {}, dispatchPrompt, session: retainedSessionHandle,
      fs: { stat: vi.fn(), readBatch: vi.fn(), write: vi.fn(), uploadData },
    });
    const provider = createTangleProvider({ capabilities, readTurnAttachment: read, client: {
      create: async () => box, get: async () => box,
      getBackend: async (type) => ({
        type, name: type, description: "", callerCredentialOnly: false,
        capabilities: { streaming: true, toolUse: true, reasoning: true, multimodal: false,
          imageInput: false, contextWindow: 10, mcp: false, sessions: true,
          configurable: false, interactions: [], executionCorrelation: false, fileInput: false },
      }),
    } });
    const environment = await provider.create({ profile: { name: "worker" } });
    await expect(environment.dispatch!({
      parts: [{ type: "file", filename: "notes.bin", url: hashUrl(Buffer.from("notes")) }],
      sessionId: "session-custom", turnId: "turn-custom", detach: true,
    })).rejects.toThrow("does not report that it accepts file attachments");
    for (const call of [read, uploadData, dispatchPrompt]) expect(call).not.toHaveBeenCalled();
  });

  it("refuses bytes that do not match the selected hash", async () => {
    const prompt = tangleTurnPrompt(plainBox, () => Buffer.from("changed"));
    await expect(prompt({ parts: [{ type: "file", filename: "notes.txt", url: hashUrl(Buffer.from("selected")) }] }))
      .rejects.toThrow("no longer matches the selected bytes");
  });

  it("counts every attachment of a turn against one byte limit", async () => {
    const bytes = Buffer.alloc(MAX_TANGLE_TURN_ATTACHMENT_BYTES / 2 + 1, 7);
    const uploadData = vi.fn(async (path: string, body: Uint8Array) => ({
      path, size: body.byteLength, hash: createHash("sha256").update(body).digest("hex"),
    }));
    const prompt = tangleTurnPrompt({ ...plainBox, fs: { uploadData } } as unknown as SandboxInstanceLike, () => bytes);
    const part = { type: "file" as const, filename: "large.bin", url: hashUrl(bytes) };
    await expect(prompt({ parts: [part, part] })).rejects.toThrow("exceed the Tangle turn byte limit");
    expect(uploadData).toHaveBeenCalledTimes(1);
  });

  it("stops waiting for an upload when the caller aborts", async () => {
    const bytes = Buffer.alloc(1024 * 1024, 3);
    const abort = new AbortController();
    const uploadData = vi.fn(() => {
      queueMicrotask(() => abort.abort());
      return new Promise<never>(() => {});
    });
    const prompt = tangleTurnPrompt({ ...plainBox, fs: { uploadData } } as unknown as SandboxInstanceLike, () => bytes);
    await expect(prompt({
      parts: [{ type: "file", filename: "large.bin", url: hashUrl(bytes) }], signal: abort.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
  });

  it.each([true, false])("frees the session when a hanging attachment read is aborted (detach: %s)", async (detach) => {
    const bytes = Buffer.from("notes");
    const abort = new AbortController();
    const dispatchPrompt = vi.fn(async (_message, options) => ({
      sessionId: options?.sessionId, executionId: options?.executionId,
      runControlRef: options?.runControlRef, status: "running", dispatched: true, alreadyExisted: false,
    })) as unknown as NonNullable<SandboxInstanceLike["dispatchPrompt"]>;
    const direct = vi.fn(retainedSessionHandle("session-hang").prompt);
    const box = retainedDeployment({
      id: "sbx-hang", async *streamPrompt() {}, dispatchPrompt,
      session: (id) => ({ ...retainedSessionHandle(id), prompt: direct }),
    });
    // The first read never settles and ignores its signal; the second returns the bytes.
    const read = vi.fn<(sha256: string) => Uint8Array | Promise<Uint8Array>>(() => bytes);
    read.mockImplementationOnce(() => {
      queueMicrotask(() => abort.abort());
      return new Promise<never>(() => {});
    });
    const provider = createTangleProvider({ readTurnAttachment: read, client: {
      create: async () => box, get: async () => box,
      getBackend: async (type) => ({
        type, name: type, description: "", callerCredentialOnly: false,
        capabilities: { streaming: true, toolUse: true, reasoning: true, multimodal: false,
          imageInput: false, contextWindow: 10, mcp: false, sessions: true,
          configurable: false, interactions: [], executionCorrelation: false, fileInput: true },
      }),
    } });
    const environment = await provider.create({ profile: { name: "worker" } });
    const session = environment.session!("session-hang");
    const parts: InputPart[] = [{ type: "file", filename: "notes.txt", url: hashUrl(bytes) }];
    await expect(session.prompt!({ parts, turnId: "turn-hang", detach, signal: abort.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(dispatchPrompt).not.toHaveBeenCalled();
    expect(direct).not.toHaveBeenCalled();
    await session.prompt!({ parts, turnId: "turn-next", detach });
    expect(detach ? dispatchPrompt : direct).toHaveBeenCalledTimes(1);
  });
});
