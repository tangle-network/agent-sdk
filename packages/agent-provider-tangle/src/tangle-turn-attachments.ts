import { createHash } from "node:crypto";
import { basename, extname } from "node:path";
import type { InputPart } from "@tangle-network/agent-interface";
import type { AgentTurnInput } from "@tangle-network/agent-interface/environment-provider";
import type { SandboxInstanceLike, TangleProviderOptions } from "./tangle-types.js";
import { awaitWithSignal } from "./tangle-contract-safety.js";
import { promptFromTurnInput } from "./tangle-prompt.js";

/** Inline only a portion of the gateway's one-MiB JSON budget. The SDK chunks larger uploads. */
const INLINE_BYTES = 256 * 1024;
export const MAX_TANGLE_TURN_ATTACHMENT_BYTES = 32 * 1024 * 1024;

export function tangleTurnAttachmentUrl(sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid Tangle attachment SHA-256");
  return `urn:sha256:${sha256}`;
}

export type TangleTurnPrompt = (input: AgentTurnInput, signal?: AbortSignal) => Promise<string | InputPart[]>;

function remotePart(part: Exclude<InputPart, { type: "text" }>): InputPart {
  if (!part.url) return part;
  const { path: _hostFallback, ...reference } = part;
  if (reference.type !== "file" || reference.filename) return reference;
  const url = URL.canParse(part.url) ? new URL(part.url) : undefined;
  const filename = url && ["https:", "http:", "file:"].includes(url.protocol)
    ? basename(url.pathname) : undefined;
  return { ...reference, filename: filename || "attachment" };
}

/** Resolve private bytes only at the SDK boundary. Runtime hashes the short content references. */
export function tangleTurnPrompt(
  box: SandboxInstanceLike,
  read: TangleProviderOptions["readTurnAttachment"],
  accepted?: readonly InputPart["type"][],
): TangleTurnPrompt {
  return async (input, signal = input.signal) => {
    const prompt = promptFromTurnInput(input);
    if (typeof prompt === "string" || input.lastEventId !== undefined) return prompt;
    const parts: InputPart[] = [];
    let remaining = MAX_TANGLE_TURN_ATTACHMENT_BYTES;
    let inline = INLINE_BYTES;
    for (const part of prompt) {
      if (part.type === "text" || !part.url?.startsWith("urn:sha256:")) {
        parts.push(part.type === "text" ? part : remotePart(part));
        continue;
      }
      if (accepted && !accepted.includes(part.type))
        throw new Error(`This Sandbox backend does not report that it accepts ${part.type} attachments`);
      const sha256 = part.url.slice("urn:sha256:".length);
      if (tangleTurnAttachmentUrl(sha256) !== part.url || !read)
        throw new Error("No source is available for this Tangle attachment");
      signal?.throwIfAborted();
      // The caller's reader may ignore the signal, so the wait itself must end on abort.
      const bytes = await awaitWithSignal(read(sha256, signal), signal);
      signal?.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > remaining)
        throw new Error("The attached files exceed the Tangle turn byte limit");
      if (createHash("sha256").update(bytes).digest("hex") !== sha256)
        throw new Error("The Tangle attachment no longer matches the selected bytes");
      remaining -= bytes.byteLength;
      const filename = part.filename || "attachment";
      const suffix = extname(filename);
      const imageType = part.type === "image" && /^\.(png|jpe?g|gif|webp|avif)$/iu.test(suffix)
        ? `image/${suffix.slice(1).toLowerCase().replace(/^jpg$/u, "jpeg")}` : undefined;
      const mediaType = part.mediaType?.split(";", 1)[0]?.trim() || imageType || "application/octet-stream";
      if (!/^[\w.+-]+\/[\w.+-]+$/.test(mediaType))
        throw new Error("A local Tangle attachment needs a valid media type");
      let url: string;
      if (bytes.byteLength <= inline) {
        inline -= bytes.byteLength;
        url = `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
      } else {
        if (!box.fs?.uploadData) throw new Error("This Sandbox SDK cannot upload large turn attachments");
        const path = `/home/agent/.agent-inputs/uploads/${sha256}${/^\.[a-z0-9]{1,16}$/i.test(suffix) ? suffix : ""}`;
        const receipt = await awaitWithSignal(
          box.fs.uploadData(path, bytes, { mode: 0o600, ...(signal ? { signal } : {}) }), signal,
        );
        signal?.throwIfAborted();
        if (receipt.size !== bytes.byteLength || receipt.hash !== sha256)
          throw new Error("Sandbox could not verify the uploaded attachment");
        url = `file://${path}`;
      }
      parts.push({ type: part.type, filename, mediaType, url });
    }
    return parts;
  };
}
