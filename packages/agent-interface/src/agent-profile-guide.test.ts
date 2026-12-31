import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { agentProfileSchema } from "./profile-schema.js";

it("shows a whole agent in docs/agent-profile.md that the schema accepts", () => {
  const guide = readFileSync(new URL("../docs/agent-profile.md", import.meta.url), "utf8");
  const examples = [...guide.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map(([, text]) => text);
  expect(examples).toHaveLength(1);
  const profile = agentProfileSchema.parse(JSON.parse(examples[0]));
  expect(Object.keys(profile)).toEqual(
    expect.arrayContaining(["prompt", "resources", "hooks", "subagents", "mcp"]),
  );
  const skills = (profile.resources?.skills ?? []).map((skill) => skill.name);
  for (const file of profile.resources?.files ?? []) {
    const [skill, ...path] = (file.resource.name ?? "").split("/");
    expect(skills).toContain(skill);
    expect(file.path.endsWith(`/${skill}/${path.join("/")}`)).toBe(true);
  }
});
