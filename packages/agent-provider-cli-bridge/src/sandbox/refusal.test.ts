import type { AgentProfile, AgentProfilePrivilege } from "@tangle-network/agent-interface";
import { describe, expect, it } from "vitest";
import { validateBoxProfile } from "./refusal.js";

describe("box profile privilege", () => {
  const privilegeIssues = (privilege: AgentProfilePrivilege) => {
    const profile: AgentProfile = { name: "privilege", harness: "claude-code", privilege };
    return validateBoxProfile(profile, undefined, ["claude-code"]).issues.filter((issue) => issue.path === "profile.privilege");
  };

  it("runs user and refuses an elevated privilege instead of running it as user", () => {
    expect(privilegeIssues("user")).toEqual([]);
    for (const privilege of ["rootless", "root"] as const) {
      expect(privilegeIssues(privilege)).toEqual([expect.objectContaining({ level: "error", code: "axis_refused" })]);
    }
  });
});
