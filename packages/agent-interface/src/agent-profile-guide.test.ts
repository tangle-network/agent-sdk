import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { agentProfileSchema } from "./profile-schema.js";

const guide = readFileSync(
  new URL("../docs/agent-profile.md", import.meta.url),
  "utf8",
);
const blocks = (language: string) =>
  [...guide.matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, "gm"))].map(
    ([, text]) => text,
  );
/** Each side of a before-and-after block, as the profile a reader would write from it. */
const side = (block: string, sign: "+" | "-") =>
  JSON.parse(
    `{"name":"example",${block
      .split("\n")
      .filter((line) => line.startsWith(sign))
      .map((line) => line.slice(1))
      .join("\n")}}`,
  );

describe("docs/agent-profile.md", () => {
  it("shows a whole agent that the schema accepts", () => {
    const [example, ...rest] = blocks("json");
    expect(rest).toEqual([]);
    const profile = agentProfileSchema.parse(JSON.parse(example));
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

  it("corrects each mistake with a profile the schema accepts", () => {
    const mistakes = blocks("diff");
    expect(mistakes).toHaveLength(3);
    for (const mistake of mistakes) {
      expect(Object.keys(side(mistake, "-"))).toEqual(["name", "prompt"]);
      expect(agentProfileSchema.parse(side(mistake, "+"))).not.toHaveProperty("prompt");
    }
  });

  it("gives every skill a description that strict YAML accepts", () => {
    const profiles = [
      ...blocks("json").map((text) => JSON.parse(text)),
      ...blocks("diff").map((text) => side(text, "+")),
    ];
    const skills = profiles.flatMap((profile) => profile.resources?.skills ?? []);
    expect(skills.length).toBeGreaterThan(1);
    for (const skill of skills) {
      const header = /^---\r?\n([\s\S]*?)^---\r?$/m.exec(skill.content);
      if (!header || header.index !== 0) throw new Error(`Missing frontmatter in ${skill.name}`);
      const fields = parse(header[1], { strict: true });
      expect(fields?.name).toBe(skill.name);
      expect(fields?.description).toEqual(expect.any(String));
      expect(fields.description.trim()).not.toBe("");
    }
  });
});
