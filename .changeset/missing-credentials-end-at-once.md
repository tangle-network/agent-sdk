---
"@tangle-network/agent-provider-tangle": patch
---

Refuse a subscription profile on a provider without credentials as a credential refusal (`model_credential_refused`), so a caller ends the work at once instead of repeating a create that can never succeed.
