---
"@tangle-network/agent-interface": minor
"@tangle-network/agent-provider-tangle": minor
---

`wake` says which files the environment came back with. `sleep` returns `{ filesystemId }`; store it and pass it to `wake`, also after a restart of your process. `wake` returns `{ files, filesystemId }`: `same`, or `restored` when the provider rebuilt the computer from a backup of this environment, so that files outside the home directory may be missing. With any other files, or when the provider does not name them, it rejects with an `EnvironmentProviderError` of code `conflict`, which is not retryable. Without `filesystemId`, the Tangle provider compares with the name the stopped sandbox still has. A provider of your own that offers the pair has to return these values.
