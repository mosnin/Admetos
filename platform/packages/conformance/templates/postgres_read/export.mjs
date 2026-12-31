import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { reviewMcpProduct } from "@admetos/conformance";
import { definitions, review } from "./product.mjs";

const [out, ...extra] = process.argv.slice(2);
if (!out?.trim() || extra.length) throw Error("Supply a new review directory");
const { manifest, listing } = definitions();
const report = await reviewMcpProduct(manifest, { listing });
if (!report.ok) throw Error(report.problems.join("\n"));
const release = await review();
const files = { "admetos.app": manifest, "tools-list": listing, review: report, "postgres-review": release };
await mkdir(out, { mode: 0o700 });
for (const [name, data] of Object.entries(files)) {
  await writeFile(resolve(out, name + ".json"), JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
console.log("Compare the candidate with the independently approved digest", release.pin);
