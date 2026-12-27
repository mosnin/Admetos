import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { collectHealth, checkBudget } from "./aggregate.mjs";

const usage = "node integrations/mcp/health/cli.mjs --input <gateway.ndjson|-> [--budget file.json]";
async function readBudget(file) {
  const f = await open(file, "r");
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) throw Error();
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await f.read(data);
    if (bytesRead !== stat.size) throw Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead)));
  } finally {
    await f.close();
  }
}
async function run(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return 0;
  }
  if (args[0] !== "--input" || !args[1] || !(args.length === 2 || (args.length === 4 && args[2] === "--budget" && args[3]))) {
    console.error(usage);
    return 2;
  }
  try {
    const budget = args.length === 4 ? await readBudget(args[3]) : undefined;
    const data = args[1] === "-" ? process.stdin : createReadStream(args[1]);
    const report = await collectHealth(data);
    const result = budget === undefined ? report : { ...report, evaluation: checkBudget(report, budget) };
    console.log(JSON.stringify(result, null, 2));
    return result.clean && result.evaluation?.ok !== false ? 0 : 1;
  } catch {
    console.error("Could not read a local gateway log or budget. Check the file format, targets and input limits.");
    return 2;
  }
}
process.exitCode = await run(process.argv.slice(2));
