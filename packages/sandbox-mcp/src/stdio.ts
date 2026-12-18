#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Sandbox } from "@tangle-network/sandbox";
import { createSandboxMcpServer } from "./index.js";

const server = createSandboxMcpServer(new Sandbox({}));
await server.connect(new StdioServerTransport());
