import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import type {
  AgentCandidateConfigValue,
  AgentCandidateGitHubRepository,
  AgentCandidateJsonValue,
  Sha256Digest,
} from "./agent-candidate.js";

const sha256Pattern = /^sha256:[a-f0-9]{64}$/;
const gitObjectPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const environmentNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const mediaTypePattern =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const githubComponentPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const secretNamePattern =
  /(?:^|[_-])(?:api[_-]?key|access[_-]?key|private[_-]?key|token|secret|password|credentials?|authorization|cookie|database[_-]?url|dsn|pat)(?:[_-]|$)/i;
const obviousSecretValuePattern =
  /(?:\bsk[-_][-_A-Za-z0-9]{10,}\b|\bgh[pousr]_[A-Za-z0-9]{12,}\b|\bgithub_pat_[A-Za-z0-9_]{12,}\b|\bAKIA[A-Z0-9]{12,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+\S+)/;
const controlCharacterPattern = /[\u0000-\u001f\u007f]/;
const reservedWorkspaceRoots = new Set([".git", ".sidecar"]);
const shellNames = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "cmd",
  "cmd.exe",
  "powershell",
  "pwsh",
]);
const blockedHostnames = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google",
]);

export type RelativePathSafetyIssue =
  | "empty"
  | "control-character"
  | "malformed-unicode"
  | "absolute"
  | "backslash"
  | "parent-traversal";

export type PathSafetyIssue = "control-character" | "malformed-unicode";

export const sha256DigestSchema = z
  .string()
  .regex(sha256Pattern) as z.ZodType<Sha256Digest>;
export const gitObjectSchema = z.string().regex(gitObjectPattern);
export const environmentNameSchema = z.string().regex(environmentNamePattern);
export const headerNameSchema = z.string().regex(headerNamePattern);
export const agentCandidateMediaTypeSchema = z.string().regex(mediaTypePattern);

// Use the host's single-pass hash when available without adding a Node import
// to the browser entry point. Both paths encode the same UTF-8 bytes.
const nativeHash = globalThis.process?.getBuiltinModule?.("node:crypto")?.hash;
const utf8 = new TextEncoder();

export function sha256Utf8(value: string): Sha256Digest {
  if (nativeHash) return `sha256:${nativeHash("sha256", value, "hex")}`;
  return sha256Bytes(utf8.encode(value));
}

export function sha256Bytes(value: Uint8Array): Sha256Digest {
  if (nativeHash) return `sha256:${nativeHash("sha256", value, "hex")}`;
  return digestHex(sha256(value));
}

function digestHex(bytes: Uint8Array): Sha256Digest {
  return `sha256:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** RFC 8785 serialization used by every candidate-producing package. */
export function canonicalCandidateJson(value: unknown): string {
  const parts: string[] = [];
  writeCanonicalCandidate(value, (part) => parts.push(part));
  return parts.join("");
}

export function canonicalCandidateBytes(
  value: unknown,
): Uint8Array {
  return utf8.encode(canonicalCandidateJson(value));
}

/** The digest of {@link canonicalCandidateBytes}, hashed piece by piece: memory stays near the value's own size, not several times its encoding. */
export function canonicalCandidateDigest(
  value: unknown,
): Sha256Digest {
  let hash: ReturnType<typeof sha256.create> | undefined;
  let pending = "";
  writeCanonicalCandidate(value, (part) => {
    pending += part;
    if (pending.length >= 65_536) {
      hash ??= sha256.create();
      hash.update(utf8.encode(pending));
      pending = "";
    }
  });
  if (!hash) return sha256Utf8(pending);
  return digestHex(hash.update(utf8.encode(pending)).digest());
}

export function omitTopLevelDigest<T extends { digest: Sha256Digest }>(
  value: T,
): Omit<T, "digest"> {
  const { digest: _digest, ...material } = value;
  return material;
}

function writeCanonicalCandidate(value: unknown, write: (part: string) => void): void {
  if (!isCanonicalJsonValue(value)) {
    throw new Error(
      `candidate document must be finite, acyclic RFC 8785 JSON${refusedPlace(value)}`,
    );
  }
  const walk = (item: AgentCandidateJsonValue): void => {
    if (item === null || typeof item !== "object") {
      write(JSON.stringify(item));
    } else if (Array.isArray(item)) {
      write("[");
      item.forEach((member, index) => {
        if (index > 0) write(",");
        walk(member);
      });
      write("]");
    } else {
      write("{");
      Object.keys(item).sort().forEach((key, index) => {
        write(`${index > 0 ? "," : ""}${JSON.stringify(key)}:`);
        walk(item[key] as AgentCandidateJsonValue);
      });
      write("}");
    }
  };
  walk(value as AgentCandidateJsonValue);
}

export function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** Return shared boundary violations for path strings. */
export function pathSafetyIssues(value: string): PathSafetyIssue[] {
  const issues: PathSafetyIssue[] = [];
  if (controlCharacterPattern.test(value)) issues.push("control-character");
  if (!isWellFormedUnicode(value)) issues.push("malformed-unicode");
  return issues;
}

/** Return shared boundary violations for paths that must stay inside a workspace. */
export function relativePathSafetyIssues(value: string): RelativePathSafetyIssue[] {
  const issues: RelativePathSafetyIssue[] = [...pathSafetyIssues(value)];
  if (value.length === 0) issues.push("empty");
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) issues.push("absolute");
  if (value.includes("\\")) issues.push("backslash");
  if (value.split("/").includes("..")) issues.push("parent-traversal");
  return issues;
}

export function isSafeRelativePath(value: string, allowDot: boolean): boolean {
  if (relativePathSafetyIssues(value).length > 0) return false;
  if (value === ".") return allowDot;
  const parts = value.split("/");
  return (
    parts.every((part) => part.length > 0 && part !== ".") &&
    !parts.some((part) => reservedWorkspaceRoots.has(part))
  );
}

export function isSafeExecutable(value: string): boolean {
  if (
    value.length === 0 ||
    controlCharacterPattern.test(value) ||
    !isWellFormedUnicode(value) ||
    /\s/.test(value) ||
    value.includes("\\") ||
    !/^[A-Za-z0-9._+/-]+$/.test(value)
  ) {
    return false;
  }
  const parts = value.split("/");
  if (value.startsWith("/")) parts.shift();
  if (
    parts.length === 0 ||
    parts.some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    return false;
  }
  return !shellNames.has(parts.at(-1)?.toLowerCase() ?? "");
}

export function isObviouslyPrivateHostname(rawHostname: string): boolean {
  const literal = rawHostname.toLowerCase().replace(/^\[|\]$/g, "");
  let hostname = literal;
  try {
    const parsed = new URL(
      `http://${literal.includes(":") ? `[${literal}]` : literal}/`,
    );
    hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  } catch {
    // Non-URL hostnames remain ordinary DNS names and are handled below.
  }
  if (blockedHostnames.has(hostname) || hostname.endsWith(".localhost")) {
    return true;
  }
  if (hostname.includes(":")) {
    const firstHextet = hostname.split(":", 1)[0] ?? "";
    if (
      hostname === "::" ||
      hostname === "::1" ||
      hostname.startsWith("fe8") ||
      hostname.startsWith("fe9") ||
      hostname.startsWith("fea") ||
      hostname.startsWith("feb") ||
      firstHextet.startsWith("fc") ||
      firstHextet.startsWith("fd") ||
      hostname.startsWith("::ffff:")
    ) {
      return true;
    }
  }
  const parts = hostname.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const [a, b] = parts;
  if (a === undefined || b === undefined) {
    return false;
  }
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  ) {
    return true;
  }
  return false;
}

/**
 * Where a refused document breaks the rule and how: ` (at $.3.0: a string of 512 characters, half a character at 511)`.
 * Each step is a field's number in its object or an array index. A key can be a person's own text, so no key is named.
 */
function refusedPlace(document: unknown): string {
  const above = new Set<object>();
  const refused = (value: unknown) => !isCanonicalJsonValue(value, above);
  let value = document;
  let path = "$";
  while (typeof value === "object" && value !== null && !above.has(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
      return ` (at ${path}: an object that is not plain)`;
    }
    above.add(value);
    const entries: unknown[] = Array.isArray(value) ? value : Object.entries(value).flat();
    const index = entries.findIndex(refused); // an object's keys and values take turns
    if (index < 0) return ` (at ${path})`;
    path += `.${Array.isArray(value) ? index : index >> 1}`;
    if (!Array.isArray(value) && index % 2 === 0) return ` (at ${path}: a key with half a character)`;
    value = entries[index];
  }
  if (typeof value === "string") {
    const half = value.search(/\p{Surrogate}/u);
    return ` (at ${path}: a string of ${value.length} characters, half a character at ${half})`;
  }
  if (typeof value === "number") return ` (at ${path}: a number that is not finite)`;
  return ` (at ${path}: ${typeof value === "object" ? "a cycle" : typeof value})`;
}

export function isCanonicalJsonValue(
  value: unknown,
  ancestors = new Set<object>(),
): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return isWellFormedUnicode(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;

  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    return false;
  }

  const nextAncestors = new Set(ancestors).add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      // A sparse hole serializes to the same bytes as a dense null but is a
      // distinct in-memory value, so two observable inputs would share one
      // content digest. Reject the sparse form; never change the output bytes.
      if (!(index in value)) return false;
      if (!isCanonicalJsonValue(value[index], nextAncestors)) return false;
    }
    return true;
  }
  return Object.entries(value).every(
    ([key, entry]) =>
      isWellFormedUnicode(key) && isCanonicalJsonValue(entry, nextAncestors),
  );
}

function hasCredentialBearingUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username !== "" || url.password !== "") return true;
    return [...url.searchParams.keys()].some((key) => secretNamePattern.test(key));
  } catch {
    return false;
  }
}

/**
 * Whether a string holds an obvious credential: a provider key (`sk-`, `gh*_`,
 * `github_pat_`, `AKIA`), a PEM private key, a bearer token, or a URL with
 * userinfo or a credential-named query parameter. The agent-eval redaction
 * core calls it, so candidate validation and trace redaction agree.
 */
export function looksLikeCredential(value: string): boolean {
  return obviousSecretValuePattern.test(value) || hasCredentialBearingUrl(value);
}

function isPublicConfigValue(value: string): boolean {
  return (
    !controlCharacterPattern.test(value) &&
    isWellFormedUnicode(value) &&
    !looksLikeCredential(value)
  );
}

/** Shared public reference owner; resolution belongs to the trusted executor. */
export const agentCandidateSecretRefSchema = z.strictObject({
  kind: z.literal("secret-ref"),
  key: z.string().min(1).max(500).refine(
    (value) => value.trim().length > 0 && isPublicConfigValue(value),
    "secret reference key must be a public non-credential identity",
  ),
  format: z.enum(["raw", "bearer"]).optional(),
});

export const agentCandidatePublicValueSchema = z.strictObject({
  kind: z.literal("public"),
  value: z.string().refine(
    isPublicConfigValue,
    "candidate config cannot carry credentials; the evaluator owns model authorization",
  ),
});
export const agentCandidateConfigValueSchema = z.discriminatedUnion("kind", [
  agentCandidatePublicValueSchema,
  agentCandidateSecretRefSchema,
]) satisfies z.ZodType<AgentCandidateConfigValue>;

function configRecordSchema(keySchema: z.ZodString) {
  return z
    .record(keySchema, agentCandidateConfigValueSchema)
    .superRefine((config, ctx) => {
      for (const name of Object.keys(config)) {
        if (secretNamePattern.test(name) && config[name]?.kind !== "secret-ref") {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: "candidate config cannot declare credential-bearing names",
          });
        }
      }
    });
}

export const environmentConfigSchema = configRecordSchema(
  environmentNameSchema,
);

export const agentCandidateGitHubRepositorySchema = z
  .object({
    kind: z.literal("github"),
    owner: z
      .string()
      .regex(githubComponentPattern)
      .refine((value) => value !== "." && value !== ".."),
    repo: z
      .string()
      .regex(githubComponentPattern)
      .refine((value) => value !== "." && value !== ".."),
  })
  .strict() satisfies z.ZodType<AgentCandidateGitHubRepository>;

export function addDuplicateIssues(
  values: readonly string[] | undefined,
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (!values) return;
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    if (seen.has(value)) {
      ctx.addIssue({
        code: "custom",
        path: [...path, index],
        message: `duplicate value '${value}'`,
      });
    }
    seen.add(value);
  }
}

export function sameGitObjectFormat(...values: string[]): boolean {
  return new Set(values.map((value) => value.length)).size === 1;
}
