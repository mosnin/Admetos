// This command is the test process. It never listens on a port or reads workspace credentials.
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { MCP_PROTOCOL_VERSIONS, toolErrorDetails } from "@admetos/contracts";
import { localNotes, sample } from "./dist/local.js";

const { values: { stdio, edit, modern, help } } = parseArgs({ options: {
  stdio: { type: "boolean" }, modern: { type: "boolean" }, edit: { type: "boolean" }, help: { type: "boolean" },
} });
const write = line => new Promise((resolve, reject) =>
  process.stdout.write(line, error => error ? reject(error) : resolve()));
process.stdout.on("error", () => { process.exitCode = 1; });

function examples() {
  const calls = [
    ["get", { urn: sample }],
    ...(edit ? [
      ["save", { urn: sample, version: 0, value: { text: "Hello" }, requestId: "first" }],
      ["receipt", { urn: sample, requestId: "first" }],
    ] : []),
  ];
  return calls.map(([name, args]) => name + " " + JSON.stringify(args)).join("\n") + "\n";
}

// A small interactive client for the exact same messages an MCP host sends.
function terminal() {
  let next = 0, last;
  const listed = new Map();
  const rpc = (method, params, id = ++next) => {
    last = method;
    return Buffer.from(JSON.stringify({ jsonrpc: "2.0", method, params, ...(id === null ? {} : { id }) }) + "\n");
  };
  async function* commands() {
    yield rpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSIONS[0], capabilities: {},
      clientInfo: { name: "local-terminal", version: "1" } });
    yield rpc("notifications/initialized", {}, null);
    yield rpc("tools/list", {});
    await write(examples());
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity,
      ...(process.stdin.isTTY && process.stdout.isTTY ? { output: process.stdout, prompt: "> " } : {}) });
    const prompt = () => { if (rl.terminal) rl.prompt(); };
    try {
      prompt();
      for await (const raw of rl) {
        const line = raw.trim();
        if (line === "/quit") break;
        if (line === "/help") await write(examples());
        else if (line === "/schema" || line.startsWith("/schema ")) {
          const tool = listed.get(line.slice(7).trim());
          await write(tool ? JSON.stringify(tool, null, 2) + "\n" : "Try /schema get or list more tools with /tools.\n");
        } else if (line === "/tools" || line.startsWith("/tools ")) {
          const cursor = line.slice(6).trim();
          yield rpc("tools/list", cursor ? { cursor } : {});
        } else if (line) {
          const name = /^\S+/.exec(line)[0];
          const source = line.slice(name.length).trim() || "{}";
          // Keep framing and tool validation in the same path as an MCP client.
          let args;
          try { args = JSON.parse(source); }
          catch { await write("Use a tool name and one JSON object. Try /help.\n"); prompt(); continue; }
          yield rpc("tools/call", { name, arguments: args });
        }
        prompt();
      }
    } finally { rl.close(); }
  }
  async function show(line) {
    const { id, result, error } = JSON.parse(line);
    if (id !== next || (error && last === "initialize")) throw new Error("Cannot start the local client");
    if (error) return write(JSON.stringify(error) + "\n");
    if (last === "initialize") {
      await write("Field Notes · Local test agent · " + (edit ? "Edits enabled" : "Read only") + "\n");
      await write("Use test data. Closing the process discards this workspace.\n");
      if (!edit) await write("For local saves, start a new session with npm run dev -- --edit.\n");
      return write("Use /tools, /schema get, /help or /quit.\n\n");
    }
    if (last === "tools/list") {
      for (const tool of result.tools) {
        listed.set(tool.name, tool);
        await write(tool.name + "  " + tool.description + "\n");
      }
      if (result.nextCursor) await write("Next page with /tools " + result.nextCursor + "\n");
      return write("\n");
    }
    return write(JSON.stringify(toolErrorDetails(result) ?? result.structuredContent ?? result.content, null, 2) + "\n");
  }
  return { input: commands(), write: show };
}

if (help) {
  console.error("node dev.mjs [--edit] [--stdio [--modern]]\nStart an in-memory test agent. Keep stdout for MCP with --stdio.");
} else if (modern && !stdio) {
  console.error("--modern requires --stdio.");
  process.exitCode = 1;
} else {
  try { await localNotes(stdio ? { input: process.stdin, write } : terminal(), edit, modern); }
  catch {
    console.error("The local test session stopped. Check the build, policy and client connection.");
    process.exitCode = 1;
  }
}
