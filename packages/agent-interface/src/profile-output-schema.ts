import { z } from "zod";
import { boundedEventContentStringSchema, boundedJsonRecordSchema } from "./contract-limits.js";

/** An authored JSON object schema for a provider's native structured output. */
export const agentOutputSchema = boundedJsonRecordSchema.and(
  z.looseObject({ type: z.literal("object") }),
);

export type AgentOutputSchema = z.infer<typeof agentOutputSchema>;

const schemaDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);

/** Carrier for an exact provider's terminal structured value and authored schema identity. */
export const agentStructuredOutputReceiptSchema = z.strictObject({
  schemaDigest,
  value: boundedJsonRecordSchema,
});

/** The same receipt for a value past the bounds of `value`, such as a list of 2,000 entries. The
 *  value travels as JSON text, which only the byte bound of an event limits. */
export const agentStructuredOutputTextReceiptSchema = z.strictObject({
  schemaDigest,
  value_json: boundedEventContentStringSchema,
});

/** Read either receipt: parsing gives the digest and the whole value, whichever way it travelled.
 *  A receipt that holds both forms or neither is refused. */
export const agentStructuredOutputResultSchema = z.union([
  agentStructuredOutputReceiptSchema,
  agentStructuredOutputTextReceiptSchema.transform((receipt, context) => {
    try {
      const value: unknown = JSON.parse(receipt.value_json);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return { schemaDigest: receipt.schemaDigest, value: value as Record<string, unknown> };
      }
    } catch {
      // The parser's message can quote the agent's private answer.
    }
    context.addIssue({ code: "custom", path: ["value_json"], message: "value_json is not the text of a JSON object" });
    return z.NEVER;
  }),
]);
