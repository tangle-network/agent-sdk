import { expect, it } from "vitest";
import { agentStructuredOutputReceiptSchema, agentStructuredOutputResultSchema } from "./index.js";

const schemaDigest = `sha256:${"0".repeat(64)}`;
const read = (receipt: object) => agentStructuredOutputResultSchema.safeParse({ schemaDigest, ...receipt });

it.each([
  ["a list of 2,000 entries", { rows: Array.from({ length: 2_000 }, (_, index) => index) }],
  ["a text of 20,000 characters", { text: "x".repeat(20_000) }],
])("reads %s whole from value_json, which value refuses", (_case, value) => {
  expect(agentStructuredOutputReceiptSchema.safeParse({ schemaDigest, value }).success).toBe(false);
  expect(read({ value_json: JSON.stringify(value) }).data).toEqual({ schemaDigest, value });
});

it("reads value as it came", () => {
  expect(read({ value: { answer: 42 } }).data).toEqual({ schemaDigest, value: { answer: 42 } });
});

it.each([
  ["neither form", {}],
  ["both forms", { value: { answer: 42 }, value_json: '{"answer":42}' }],
  ["a list", { value_json: "[1]" }],
  ["null", { value_json: "null" }],
  ["text past the bound of an event", { value_json: JSON.stringify({ text: "x".repeat(1_048_576) }) }],
])("refuses %s", (_case, receipt) => {
  expect(read(receipt).success).toBe(false);
});

it("does not quote the answer when its text is cut", () => {
  const { error } = read({ value_json: '{"account":"made-up-answer' });
  expect(error?.message).toContain("value_json is not the text of a JSON object");
  expect(error?.message).not.toContain("made-up-answer");
});
