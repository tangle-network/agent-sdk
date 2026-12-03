import { describe, expect, it } from "vitest";
import { TokenUsageSchema } from "./execution-types.js";

describe("TokenUsageSchema tokensKnown", () => {
  const counters = { inputTokens: 10, outputTokens: 2 };

  it("accepts usage that carries no mark, as every earlier producer sends it", () => {
    expect(TokenUsageSchema.parse(counters)).toEqual(counters);
  });

  it("accepts the unknown mark", () => {
    const unknown = { ...counters, tokensKnown: false };
    expect(TokenUsageSchema.parse(unknown)).toEqual(unknown);
  });

  it("refuses tokensKnown: true, because absence already means measured", () => {
    expect(
      TokenUsageSchema.safeParse({ ...counters, tokensKnown: true }).success,
    ).toBe(false);
  });
});
