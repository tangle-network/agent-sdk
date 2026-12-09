---
"@tangle-network/agent-interface": patch
---

Add the agent problem report: a typed `AgentProblemReport` (kind, summary, blocked step, target and quoted evidence) and the portable `report_problem` tool a harness lists for the model, from the root and the `/problem-report` entry. Credential-looking text is refused, and a malformed call is answered with the issues to fix.
