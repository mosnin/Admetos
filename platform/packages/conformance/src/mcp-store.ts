import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { MCP_COMMANDS_SQL, MCP_POSTGRES_COMMANDS_SQL } from "@admetos/sdk/mcp-commands";
import { MCP_READ_REDEMPTIONS_SQL, MCP_POSTGRES_READ_REDEMPTIONS_SQL } from "@admetos/sdk/mcp";

/** Write a new private review directory. The CLI never opens a database,
 * invokes a package manager, applies a migration or deploys an action. */
export async function scaffoldMcpStore(engine: string, directory: string) {
  if (!["d1", "postgres", "convex"].includes(engine) || !directory.trim()) throw Error("Invalid command store");
  const files = new Map<string, string>();
  const sources = engine === "convex" ? ["README.md", "schema.ts", "mcpCommands.ts", "mcpAdapter.ts"] : ["README.md"];
  for (const name of sources) {
    const source = new URL("../templates/" + engine + "/" + name, import.meta.url);
    files.set(name, await readFile(source, "utf8"));
  }
  if (engine !== "convex") {
    files.set("commands.sql", (engine === "d1" ? MCP_COMMANDS_SQL : MCP_POSTGRES_COMMANDS_SQL) + "\n");
    files.set("redemptions.sql", (engine === "d1" ? MCP_READ_REDEMPTIONS_SQL : MCP_POSTGRES_READ_REDEMPTIONS_SQL) + "\n");
  }
  const target = resolve(directory);
  await mkdir(target, { mode: 0o700 });
  for (const [name, text] of files) {
    await writeFile(resolve(target, name), text, { mode: 0o600, flag: "wx" });
  }
}
