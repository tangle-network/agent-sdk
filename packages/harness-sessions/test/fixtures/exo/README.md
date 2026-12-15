# Exo thread recording

The 24 unchanged files under `events/` are the complete event directory of one thread. [Exo](https://github.com/exoharness/exo/tree/d8c78197ffdd3cae7f7d824e0bff062e3457bc45) binary SHA-256 `260b549fed7b267b5983fb9776c4f26ddaf7d7e0c2eb2f6c9a3032a75277cb7a` wrote them in an isolated Linux home. The [scripted loopback peer](https://github.com/tangle-network/agent-container/blob/0db7cedd3d128a631fcfe77fd48b77e690c69436/packages/sdk-provider-cli-base/tests/adapters/exo/native-tool-turn.test.ts) used a local placeholder and no provider. The native `basic` harness ran real shell commands in a temporary working directory.

```sh
exo run "$def" --sandbox local-process --mount "$work:/workspace:rw" --verbosity minimal --prompt 'Read the proof marker.'
exo run "$def" --sandbox local-process --mount "$work:/workspace:rw" --verbosity minimal --thread "$thread" --prompt 'Show the controlled failure.'
exo run "$def" --sandbox local-process --mount "$work:/workspace:rw" --verbosity minimal --thread "$thread" --prompt 'Reply without a command.'
exo thread events "$agent" "$thread"
```

Exo printed the agent and thread ids on the first call. The first command assembled a random marker with `printf`, and the second wrote `expected nonzero exit` to stderr and exited with code 6. The third turn issued no command. The peer scripted five responses with prompt counts 1301 through 1305, output counts 131 through 135, alternating cache reads 100 and 200, and reasoning counts 1 through 5. The final CLI page contained 41 events. Its independent stdout digest is the oracle in the integration check. Ids, timestamps, marker and loopback port vary between runs.
