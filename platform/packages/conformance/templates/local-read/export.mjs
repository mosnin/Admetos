import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { reviewMcpProduct } from "@admetos/conformance";
import { definitions } from "./product.mjs";

const [out, ...extra] = process.argv.slice(2);
if (!out?.trim() || extra.length) throw Error("Supply a new review directory");
const { manifest, listing } = definitions();
const review = await reviewMcpProduct(manifest, { listing });
if (!review.ok) throw Error(review.problems.join("\n"));
await mkdir(out, { mode: 0o700 });
for (const [name, data] of Object.entries({ "admetos.app": manifest, "tools-list": listing, review })) {
  await writeFile(resolve(out, name + ".json"), JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
