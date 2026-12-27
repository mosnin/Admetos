import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { collectHealth, openBudget } from "./aggregate.mjs";

const usage = "node integrations/mcp/health/cli.mjs --input <gateway.ndjson|-> [--budget file.json [--expect-budget sha256:<hex>]]\n       node integrations/mcp/health/cli.mjs --plan file.json";
async function readBudget(file, expected) {
  const f = await open(file, "r");
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) throw Error();
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await f.read(data);
    if (bytesRead !== stat.size) throw Error();
    // Observe a validation failure before awaiting close in finally.
    return await openBudget(data.subarray(0, bytesRead), expected);
  } finally {
    await f.close();
  }
}
async function run(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return 0;
  }
  if (args.length === 2 && args[0] === "--plan" && args[1]) {
    try {
      const { plan } = await readBudget(args[1]);
      if (!plan) throw Error();
      console.log(JSON.stringify(plan, null, 2));
      return plan.feasible ? 0 : 1;
    } catch {
      console.error("Could not plan a fixed sample. Check the budget v2 file and its rate targets.");
      return 2;
    }
  }
  const pinned = args.length === 6 && args[4] === "--expect-budget" && /^sha256:[0-9a-f]{64}$/.test(args[5]);
  const targets = (args.length === 4 || pinned) && args[2] === "--budget" && args[3];
  if (args[0] !== "--input" || !args[1] || !(args.length === 2 || targets)) {
    console.error(usage);
    return 2;
  }
  try {
    const budget = targets ? await readBudget(targets, args[5]) : undefined;
    const data = args[1] === "-" ? process.stdin : createReadStream(args[1]);
    const report = await collectHealth(data);
    const result = budget === undefined ? report : { ...report, evaluation: budget.check(report) };
    console.log(JSON.stringify(result, null, 2));
    return result.clean && result.evaluation?.ok !== false ? 0 : 1;
  } catch {
    console.error("Could not read a local gateway log or budget. Check the file format, targets, approved digest and input limits.");
    return 2;
  }
}
process.exitCode = await run(process.argv.slice(2));
