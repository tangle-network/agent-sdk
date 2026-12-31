---
"@tangle-network/agent-interface": minor
"@tangle-network/agent-provider-tangle": minor
---

`wake` proves that the environment came back with the same files. `sleep` returns `{ filesystemId }`; store it and pass it to `wake`, also after a restart of your process. The Tangle provider compares it with the files of the sandbox after the resume, and rejects with an `EnvironmentProviderError` of code `conflict`, not retryable, when they differ or the platform does not name them. Without `filesystemId`, `wake` compares with the name the stopped sandbox still has. A provider of your own that offers `sleep` has to return `{ filesystemId }`.
