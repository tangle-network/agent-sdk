---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

An environment can now offer `sleep` and `wake`: stop its computer with the files kept, and start it again under the same id. Both are optional, and a provider offers both or neither. Agent Runtime uses the pair to let a worker wait for its payer's money.

`sleep` returns `{ filesystemId }`, the name of the files. Store it and pass it to `wake`, also after a restart of your process. `wake` returns `{ files, filesystemId }`: `same`, or `restored` when the provider rebuilt the computer from a backup of this environment, so that files outside the home directory may be missing. With any other files, or when the provider does not name them, it rejects with an `EnvironmentProviderError` of code `conflict`, which is not retryable.

The Tangle provider stops and resumes the sandbox, which accrues no compute charge while it is stopped. It keeps the files at least 30 days by default, or as long as `deleteAfterStoppedMs` says.
