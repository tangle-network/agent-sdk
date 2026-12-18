#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Sandbox } from "sandbox-mcp-sdk";
import { createSandboxMcpServer } from "./mcp-server.js";

const server = createSandboxMcpServer(new Sandbox({}));
await server.connect(new StdioServerTransport());
