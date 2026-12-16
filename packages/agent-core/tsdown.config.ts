import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/transport/index.ts",
    "src/events/index.ts",
    "src/types/index.ts",
    "src/sse/index.ts",
    "src/telemetry/index.ts",
    "src/server-timing/index.ts",
    "src/auth/index.ts",
    "src/auth/browser.ts",
    "src/resilience/index.ts",
    "src/computer-use/index.ts",
    "src/interactions/index.ts",
    "src/interactions/mcp-server.ts",
    "src/node/index.ts",
  ],
  format: ["esm"],
  dts: { eager: true },
  clean: true,
  fixedExtension: false,
  // An optional integration the caller installs (README, MCP transport). It is
  // declared only in peerDependenciesMeta, so npm fetches no metadata for it.
  // A string matches only that exact id, and the transport imports subpaths.
  deps: { neverBundle: [/^@modelcontextprotocol\/sdk(?:\/|$)/] },
});
