// Checks an installed or unpacked copy the way an MCP client would use it:
//   node test/installed.js COMMAND [ARGS...]
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [command, ...args] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const client = new Client({ name: "install-check", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command, args }));
const { tools } = await client.listTools();
await client.close();

const names = (list) => list.map((tool) => tool.name).join(", ");
if (names(tools) !== names(manifest.tools)) throw new Error(`Unexpected tools: ${names(tools)}`);
console.log(`${client.getServerVersion().version} works with ${tools.length} tools.`);
