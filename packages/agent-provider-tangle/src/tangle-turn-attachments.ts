import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { InputPart } from "@tangle-network/agent-interface";
import type { AgentTurnInput } from "@tangle-network/agent-interface/environment-provider";
import type { SandboxInstanceLike, TangleProviderOptions } from "./tangle-types.js";
import { promptFromTurnInput } from "./tangle-prompt.js";

/** Inline only a portion of the gateway's one-MiB JSON budget. The SDK chunks larger uploads. */
const INLINE_BYTES = 256 * 1024;
export const MAX_TANGLE_TURN_ATTACHMENT_BYTES = 32 * 1024 * 1024;

export function tangleTurnAttachmentUrl(sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid Tangle attachment SHA-256");
  return `urn:sha256:${sha256}`;
}

export type TangleTurnPrompt = (input: AgentTurnInput) => Promise<string | InputPart[]>;

/** Resolve private bytes only at the SDK boundary. Runtime hashes the short content references. */
export function tangleTurnPrompt(
  box: SandboxInstanceLike,
  read: TangleProviderOptions["readTurnAttachment"],
): TangleTurnPrompt {
  return async (input) => {
    const prompt = promptFromTurnInput(input);
    if (typeof prompt === "string" || input.lastEventId !== undefined) return prompt;
    const parts: InputPart[] = [];
    let remaining = MAX_TANGLE_TURN_ATTACHMENT_BYTES;
    let inline = INLINE_BYTES;
    for (const part of prompt) {
      if (part.type === "text" || !part.url?.startsWith("urn:sha256:")) {
        parts.push(part);
        continue;
      }
      const sha256 = part.url.slice("urn:sha256:".length);
      if (tangleTurnAttachmentUrl(sha256) !== part.url || !read)
        throw new Error("No source is available for this Tangle attachment");
      input.signal?.throwIfAborted();
      const bytes = await read(sha256, input.signal);
      input.signal?.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > remaining)
        throw new Error("The attached files exceed the Tangle turn byte limit");
      if (createHash("sha256").update(bytes).digest("hex") !== sha256)
        throw new Error("The Tangle attachment no longer matches the selected bytes");
      remaining -= bytes.byteLength;
      const filename = part.filename || "attachment";
      let url: string;
      if (bytes.byteLength <= inline) {
        inline -= bytes.byteLength;
        const mediaType = part.mediaType || "application/octet-stream";
        if (!/^[\w.+-]+\/[\w.+-]+$/.test(mediaType))
          throw new Error("A local Tangle attachment needs a valid media type");
        url = `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
      } else {
        if (!box.fs?.uploadData) throw new Error("This Sandbox SDK cannot upload large turn attachments");
        const suffix = extname(filename);
        const path = `/home/agent/.agent-inputs/uploads/${sha256}${/^\.[a-z0-9]{1,16}$/i.test(suffix) ? suffix : ""}`;
        const receipt = await box.fs.uploadData(path, bytes, { mode: 0o600, signal: input.signal });
        if (receipt.size !== bytes.byteLength || receipt.hash !== sha256)
          throw new Error("Sandbox could not verify the uploaded attachment");
        url = `file://${path}`;
      }
      parts.push({ type: part.type, filename, ...(part.mediaType ? { mediaType: part.mediaType } : {}), url });
    }
    return parts;
  };
}
