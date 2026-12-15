# NanoCode parallel command recording

These are the unchanged lines 21, 30 and 31 of a 41-line NanoCode 0.7.0 journal, SHA-256 `2c830a49e7e4d5a8a26db93028e236d1dcaf3a2e5ac24283347894e3ac637310` before extraction. They preserve in-flight steps, parallel results and their retirement into a final checkpoint. The omitted records include the model tool definitions and instructions, so a reader must report missing history.

[The pinned binary](https://github.com/nanocodexyz/nanocode/tree/6ed92be87b3a2f704a7af857a2237b3fccafbb27) has SHA-256 `afb1008dafb98d53b3624eefe4c1ea2d19a2a7d4e561170fe8078b724a8033b6` after decompression. Run in a fresh temporary home on Linux with the [scripted loopback peer](https://github.com/tangle-network/agent-container/blob/0db7cedd3d128a631fcfe77fd48b77e690c69436/packages/sdk-provider-cli-base/tests/adapters/nanocode/native-stream.test.ts#L173-L265). No model provider or paid inference is involved.

```sh
export NANOCODE_HOME="$HOME/.nanocode" NANOCODE_OPENAI_BASE_URL="$localhost_peer/v1"
export NANOCODE_MODELS_URL="$NANOCODE_OPENAI_BASE_URL/models"
export NANOCODE_OPENAI_API_KEY=local-nanocode-fixture
nanocode exec --harness codex -m tangle/canary-echo -C "$work" 'Read the local proof marker.'
nanocode exec --harness codex -m tangle/canary-echo -C "$work" -r "$id" 'Read two more markers together.'
nanocode exec --harness codex -m tangle/canary-echo -C "$work" -r "$id" 'Report the controlled arithmetic error.'
```

The CLI printed the id on stderr. The first response in each turn requested one, two and one `exec` scripts respectively. The second turn used `printf` to assemble unpredictable strings ending in `-2-RESULT` and `-3-RESULT`. The peer checked actual execution by looking for those assembled strings in the next request. It then sent `Both later markers checked.` with no tools. Response numbers 3 and 4 had 1103 and 1104 prompt tokens including 100 and 200 cached, and 133 and 134 output tokens including 3 and 4 reasoning tokens. These counters are scripted. The final turn threw a controlled error. Tool ids, event times and marker prefixes vary between runs.

## Reused ids across a missing operation boundary

`01a27985-b77f-7000-b0bd-6d1c7f8e5f9c.jsonl` retains only lines 21 and 40 of a second run of the commands above. The full 41-line journal had SHA-256 `5f3452726cd5a3301106724dbedeca746c133c566860ccb47912af4ae9614aa0`. The peer reused the first parallel script's `call_id` on the final turn. Line 21 has two open requests in one operation. Line 40 has the controlled error from a different operation whose requests are absent from this selection. Reporting that error against the earlier request contradicts the original run, in which both parallel scripts succeeded.
