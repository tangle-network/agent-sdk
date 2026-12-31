---
"@tangle-network/agent-interface": minor
"@tangle-network/agent-provider-tangle": minor
---

An environment can now offer `sleep` and `wake`: stop its computer with the files kept, and start it again under the same id. Both are optional, and a provider offers both or neither. The Tangle provider stops and resumes the sandbox, which accrues no compute charge while it is stopped. Agent Runtime uses the pair to let a worker wait for its payer's money.
