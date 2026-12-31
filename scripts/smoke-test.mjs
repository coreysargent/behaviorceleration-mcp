// Smoke test: connect to the built server over stdio and call the read-only spec tool.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, "..", "dist", "index.js");

const transport = new StdioClientTransport({ command: process.execPath, args: [entry] });
const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(transport);

const tools = await client.listTools();
console.log("tools:", tools.tools.map((t) => t.name).join(", "));

const res = await client.callTool({ name: "behaviorceleration_spec", arguments: {} });
const text = res.content?.[0]?.text ?? "";
let parsed;
try { parsed = JSON.parse(text); } catch { parsed = null; }
console.log("spec ok:", !!parsed, "products:", parsed ? Object.keys(parsed.products ?? {}).join(",") : "(unparsed)");

await client.close();
