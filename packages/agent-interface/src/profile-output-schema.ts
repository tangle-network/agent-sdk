import { z } from "zod";
import { boundedJsonRecordSchema } from "./contract-limits.js";

/** An authored JSON object schema for a provider's native structured output. */
export const agentOutputSchema = boundedJsonRecordSchema.and(
  z.looseObject({ type: z.literal("object") }),
);

export type AgentOutputSchema = z.infer<typeof agentOutputSchema>;

/** Carrier for an exact provider's terminal structured value and authored schema identity. */
export const agentStructuredOutputReceiptSchema = z.strictObject({
  schemaDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  value: boundedJsonRecordSchema,
});
