import { configDefaults, defineConfig } from "vitest/config";

// `pnpm test` runs every test that needs nothing beyond this checkout, the loopback
// integration tests under `tests/` included. Each file below needs what its variable
// names. Without it the file would only skip, or pass without asserting anything, so it
// is left out by name until the variable is set.
const requires: Record<string, string> = {
  // Starts the real Bridge server from a built cli-bridge checkout.
  "tests/cli-bridge.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  "tests/context-transfer.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  "tests/provider-evidence.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  "tests/retained-conformance.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  "tests/retained-every-runner.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  "tests/retained-replacement.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  // Needs the terminal routes (`/v1/interactive`), which cli-bridge serves from 04956c1 on.
  "tests/interactive-terminal.integration.test.ts": "CLI_BRIDGE_INTEGRATION_ROOT",
  // Boots the sandbox box image on a Docker daemon.
  "tests/sandbox-checkpoint-live.integration.test.ts": "CLI_BRIDGE_BOX_IMAGE",
  // Boots the same image and runs live model turns, which also need TANGLE_API_KEY.
  "tests/sandbox-live.integration.test.ts": "CLI_BRIDGE_BOX_IMAGE",
};

export default defineConfig({
  test: {
    // A case under `tests/` starts a real Bridge process and runs a real turn through it. One that
    // took 3.8 s on a busy gate host timed out at vitest's 5 s default on a busier one, so the
    // default no longer decides them. A case that needs longer still names its own limit.
    testTimeout: 30_000,
    exclude: [
      ...configDefaults.exclude,
      ...Object.entries(requires)
        .filter(([, variable]) => !process.env[variable]?.trim())
        .map(([file]) => file),
    ],
  },
});
