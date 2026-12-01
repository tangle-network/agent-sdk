import { z } from "zod";
import { agentProfileKnowledgeRefsSchema } from "./profile-knowledge.js";
import { candidateWorkspaceSymlinkMode } from "./agent-candidate.js";
import type {
  AgentCandidateArtifactRef,
  AgentCandidateCapturedArtifact,
  AgentCandidateEmbeddedArtifact,
  AgentCandidateFileMount,
  AgentCandidateGitHubResource,
  AgentCandidateInlineResource,
  AgentCandidateIpfsLocator,
  AgentCandidatePrivateCasLocator,
  AgentCandidateResourceRef,
  AgentCandidateResources,
  AgentCandidateS3Locator,
  AgentCandidateWorkspaceManifestMaterial,
  AgentCandidateWorkspaceSnapshotEvidence,
} from "./agent-candidate.js";
import {
  agentCandidateGitHubRepositorySchema,
  gitObjectSchema,
  isSafeRelativePath,
  isWellFormedUnicode,
  looksLikeCredential,
  sha256DigestSchema,
} from "./agent-candidate-schema-common.js";
import { agentImprovementSourceSchema } from "./agent-improvement-source.js";

const base64Alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const s3BucketPattern = /^(?!\d+\.\d+\.\d+\.\d+$)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const awsRegionPattern = /^[a-z]{2}(?:-gov)?-[a-z]+-\d$/;
const ipfsCidPattern = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,})$/;
const privateCasNamespacePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function decodedBase64ByteLength(value: string): number {
  if (value.length === 0) return 0;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function hasBase64Shape(value: string): boolean {
  // Nested quantified regexes overflow V8's stack on multi-megabyte archives.
  // A direct ASCII scan keeps validation linear without changing the wire format.
  if (value.length % 4 !== 0) return false;

  let contentLength = value.length;
  while (contentLength > 0 && value.charCodeAt(contentLength - 1) === 0x3d) {
    contentLength--;
  }
  const paddingLength = value.length - contentLength;
  if (paddingLength > 2) return false;

  for (let index = 0; index < contentLength; index++) {
    const code = value.charCodeAt(index);
    const isAlphabet =
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      (code >= 0x30 && code <= 0x39) ||
      code === 0x2b ||
      code === 0x2f;
    if (!isAlphabet) return false;
  }
  return true;
}

function hasCanonicalBase64Padding(value: string): boolean {
  if (value.endsWith("==")) {
    const index = base64Alphabet.indexOf(value.at(-3) ?? "");
    return index >= 0 && (index & 0x0f) === 0;
  }
  if (value.endsWith("=")) {
    const index = base64Alphabet.indexOf(value.at(-2) ?? "");
    return index >= 0 && (index & 0x03) === 0;
  }
  return true;
}

export const agentCandidateS3LocatorSchema = z
  .object({
    kind: z.literal("s3"),
    bucket: z.string().regex(s3BucketPattern),
    key: z
      .string()
      .refine(
        (value) =>
          isSafeRelativePath(value, false) && !looksLikeCredential(value),
        "S3 key must be a canonical relative artifact path",
      ),
    region: z.string().regex(awsRegionPattern).optional(),
  })
  .strict() satisfies z.ZodType<AgentCandidateS3Locator>;

export const agentCandidateIpfsLocatorSchema = z
  .object({
    kind: z.literal("ipfs"),
    cid: z.string().regex(ipfsCidPattern),
    path: z
      .string()
      .refine(
        (value) =>
          isSafeRelativePath(value, false) && !looksLikeCredential(value),
        "IPFS path must be a canonical relative artifact path",
      )
      .optional(),
  })
  .strict() satisfies z.ZodType<AgentCandidateIpfsLocator>;

export const agentCandidatePrivateCasLocatorSchema = z
  .object({
    kind: z.literal("private-cas"),
    namespace: z.string().regex(privateCasNamespacePattern).refine((value) => value !== "." && value !== ".."),
    digest: sha256DigestSchema,
  })
  .strict() satisfies z.ZodType<AgentCandidatePrivateCasLocator>;

export const agentCandidateArtifactLocatorSchema = z.discriminatedUnion(
  "kind",
  [agentCandidateS3LocatorSchema, agentCandidateIpfsLocatorSchema, agentCandidatePrivateCasLocatorSchema],
);

export const agentCandidateArtifactRefSchema = z
  .object({
    locator: agentCandidateArtifactLocatorSchema,
    sha256: sha256DigestSchema,
    byteLength: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((artifact, ctx) => {
    if (artifact.locator.kind === "private-cas" && artifact.locator.digest !== artifact.sha256) {
      ctx.addIssue({
        code: "custom",
        path: ["locator", "digest"],
        message: "private CAS locator digest must match artifact hash",
      });
    }
  }) satisfies z.ZodType<AgentCandidateArtifactRef>;

export const agentCandidateEmbeddedArtifactSchema = z
  .object({
    encoding: z.literal("base64"),
    content: z
      .string()
      .refine(hasBase64Shape, "content must be canonical base64"),
    sha256: sha256DigestSchema,
    byteLength: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine(validateEmbeddedArtifact) satisfies z.ZodType<AgentCandidateEmbeddedArtifact>;

export const agentCandidateCapturedArtifactSchema = z.union([
  agentCandidateArtifactRefSchema,
  agentCandidateEmbeddedArtifactSchema,
]) satisfies z.ZodType<AgentCandidateCapturedArtifact>;

export const agentCandidateWorkspaceManifestMaterialSchema = z
  .object({
    kind: z.literal("agent-candidate-workspace-manifest"),
    files: z.array(
      z
        .object({
          path: z
            .string()
            .refine(
              (value) => isSafeRelativePath(value, false),
              "workspace manifest paths must be canonical and relative",
            ),
          mode: z.union([
            z.number().int().min(0).max(0o777),
            z.literal(candidateWorkspaceSymlinkMode),
          ]),
          sha256: sha256DigestSchema,
          byteLength: z.number().int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict()
  .superRefine((material, ctx) => {
    for (let index = 1; index < material.files.length; index++) {
      const previous = material.files[index - 1]?.path ?? "";
      const current = material.files[index]?.path ?? "";
      if (previous >= current) {
        ctx.addIssue({
          code: "custom",
          path: ["files", index, "path"],
          message: "workspace manifest paths must be unique and lexicographically sorted",
        });
      }
    }
  }) satisfies z.ZodType<AgentCandidateWorkspaceManifestMaterial>;

export const agentCandidateWorkspaceSnapshotEvidenceSchema = z
  .object({
    kind: z.literal("agent-candidate-workspace-snapshot"),
    digest: sha256DigestSchema,
    material: agentCandidateWorkspaceManifestMaterialSchema,
    manifest: agentCandidateCapturedArtifactSchema,
    archive: agentCandidateCapturedArtifactSchema,
  })
  .strict()
  .superRefine((evidence, ctx) => {
    if (evidence.manifest.sha256 !== evidence.digest) {
      ctx.addIssue({
        code: "custom",
        path: ["manifest", "sha256"],
        message: "workspace digest must equal the canonical manifest hash",
      });
    }
    if (evidence.manifest.byteLength === 0 || evidence.archive.byteLength === 0) {
      ctx.addIssue({
        code: "custom",
        message: "workspace evidence requires non-empty manifest and archive bytes",
      });
    }
  }) satisfies z.ZodType<AgentCandidateWorkspaceSnapshotEvidence>;

function validateEmbeddedArtifact(
  artifact: { content: string; byteLength: number },
  ctx: z.RefinementCtx,
): void {
  if (!hasCanonicalBase64Padding(artifact.content)) {
    ctx.addIssue({
      code: "custom",
      path: ["content"],
      message: "base64 content must use canonical zero padding bits",
    });
  }
  if (decodedBase64ByteLength(artifact.content) !== artifact.byteLength) {
    ctx.addIssue({
      code: "custom",
      path: ["byteLength"],
      message: "byteLength must match the decoded base64 content",
    });
  }
}

function validateResourceSourceDigest(
  resource: { source?: { sourceDigest: string }; sha256: string },
  ctx: z.RefinementCtx,
): void {
  if (
    resource.source !== undefined &&
    resource.source.sourceDigest !== resource.sha256
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["source", "sourceDigest"],
      message: "resource source digest must equal the frozen resource digest",
    });
  }
}

export const agentCandidateInlineResourceSchema = z
  .object({
    kind: z.literal("inline"),
    name: z.string().min(1).refine(isWellFormedUnicode),
    content: z.string().refine(isWellFormedUnicode),
    sha256: sha256DigestSchema,
    byteLength: z.number().int().nonnegative(),
    source: agentImprovementSourceSchema.optional(),
  })
  .strict()
  .superRefine((resource, ctx) => {
    if (new TextEncoder().encode(resource.content).byteLength !== resource.byteLength) {
      ctx.addIssue({
        code: "custom",
        path: ["byteLength"],
        message: "byteLength must match UTF-8 content",
      });
    }
    validateResourceSourceDigest(resource, ctx);
  }) satisfies z.ZodType<AgentCandidateInlineResource>;

export const agentCandidateGitHubResourceSchema = z
  .object({
    kind: z.literal("github"),
    repository: agentCandidateGitHubRepositorySchema,
    path: z
      .string()
      .refine(
        (value) => isSafeRelativePath(value, false),
        "path must be a canonical repository-relative path",
      ),
    commit: gitObjectSchema,
    name: z.string().min(1).refine(isWellFormedUnicode).optional(),
    sha256: sha256DigestSchema,
    byteLength: z.number().int().nonnegative(),
    source: agentImprovementSourceSchema.optional(),
  })
  .strict()
  .superRefine(validateResourceSourceDigest) satisfies z.ZodType<AgentCandidateGitHubResource>;

export const agentCandidateResourceRefSchema = z.discriminatedUnion("kind", [
  agentCandidateInlineResourceSchema,
  agentCandidateGitHubResourceSchema,
]) satisfies z.ZodType<AgentCandidateResourceRef>;

export const agentCandidateFileMountSchema = z
  .object({
    path: z
      .string()
      .refine(
        (value) => isSafeRelativePath(value, false),
        "mount path must be a canonical workspace-relative path",
      ),
    resource: agentCandidateResourceRefSchema,
    executable: z.boolean().optional(),
  })
  .strict() satisfies z.ZodType<AgentCandidateFileMount>;

export const agentCandidateResourcesSchema = z
  .object({
    knowledge: agentProfileKnowledgeRefsSchema.optional(),
    files: z.array(agentCandidateFileMountSchema).optional(),
    tools: z.array(agentCandidateResourceRefSchema).optional(),
    skills: z.array(agentCandidateResourceRefSchema).optional(),
    agents: z.array(agentCandidateResourceRefSchema).optional(),
    commands: z.array(agentCandidateResourceRefSchema).optional(),
    instructions: z
      .union([z.string().refine(isWellFormedUnicode), agentCandidateResourceRefSchema])
      .optional(),
    failOnError: z.literal(true),
  })
  .strict() satisfies z.ZodType<AgentCandidateResources>;

