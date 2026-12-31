import { opendir, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { distinctJson, localBytes } from "./mcp-files.js";
import { MCP_REGISTRY_BYTES } from "./mcp-release.js";
import { composeMcpServiceDeployment, McpServiceDeploymentPins, verifyMcpServiceDeployment, type McpServiceReview } from "./mcp-services.js";
import type { CliIo } from "./run.js";

const json = async (path: string, limit: number) => distinctJson(await localBytes(path, limit, true));

async function loadReviews(root: string, pins: McpServiceDeploymentPins) {
  const dir = resolve(root);
  if (dir !== await realpath(root)) throw Error();
  const expected = new Set(pins.services.map(s => s.app));
  for await (const entry of await opendir(dir)) {
    if (!entry.isDirectory() || !expected.delete(entry.name)) throw Error();
  }
  if (expected.size) throw Error();
  let left = MCP_REGISTRY_BYTES;
  const read = async (file: string) => {
    const bytes = await localBytes(file, Math.min(left, 4 * 1024 * 1024), true);
    left -= bytes.length;
    return distinctJson(bytes);
  };
  const reviews: McpServiceReview[] = [];
  for (const { app } of pins.services) {
    const path = resolve(dir, app);
    const allowed = new Set(["admetos.app.json", "tools-list.json", "review.json"]);
    for await (const file of await opendir(path)) {
      if (!file.isFile() || !allowed.delete(file.name)) throw Error();
    }
    // Never consume an app's own report or accept paths from its documents.
    reviews.push({
      manifest: await read(resolve(path, "admetos.app.json")),
      listing: await read(resolve(path, "tools-list.json")),
    });
  }
  return reviews;
}

export async function compose(args: string[], io: CliIo, usage: string) {
  const check = args[6] === "--check";
  const flags = ["--compose-mcp", "--registry", "--reviews", ...(check ? ["--check", "--expect"] : ["--out"])];
  if (args.length !== flags.length * 2 || flags.some((flag, i) =>
    args[2 * i] !== flag || !args[2 * i + 1] || args[2 * i + 1]!.startsWith("-"))) {
    io.err(usage);
    return 2;
  }
  try {
    const pins = McpServiceDeploymentPins.safeParse(await json(args[1]!, 16 * 1024));
    if (!pins.success) {
      io.err("Supply a complete set of independently reviewed private service pins.");
      return 1;
    }
    const root = resolve(args[5]!);
    const inputs = {
      registry: await json(args[3]!, MCP_REGISTRY_BYTES),
      reviews: await loadReviews(root, pins.data),
    };
    if (check) {
      const result = await verifyMcpServiceDeployment(pins.data, {
        ...inputs, candidate: await json(args[7]!, MCP_REGISTRY_BYTES), expect: args[9]!,
      });
      io.out(JSON.stringify(result.ok ? result.report : result, null, 2));
      return result.ok ? 0 : 1;
    }
    const destination = resolve(args[7]!);
    const parent = dirname(destination);
    if (parent === root || parent.startsWith(root + sep) || await realpath(parent) !== parent) throw Error();
    const result = await composeMcpServiceDeployment(pins.data, inputs);
    if (!result.ok) {
      io.out(JSON.stringify(result, null, 2));
      return 1;
    }
    await writeFile(destination, JSON.stringify(result.candidate, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    io.out(JSON.stringify(result.report, null, 2));
    return 0;
  } catch {
    io.err("Use separate local JSON files, one exported directory per pinned app and a new output path outside the reviews.");
    return 2;
  }
}
