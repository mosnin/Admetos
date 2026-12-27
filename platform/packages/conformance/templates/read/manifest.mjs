import { mkdir, writeFile } from "node:fs/promises";
import { captureAppContract, formatAppContract } from "@admetos/conformance/review";
import { jobs } from "./dist/contract.js";

const release = formatAppContract(captureAppContract(jobs));
const review = new URL("./.admetos/", import.meta.url);
await mkdir(review, { recursive: true, mode: 0o700 });
await writeFile(new URL("contract.v1.json", review), release, { mode: 0o600 });
await writeFile(new URL("./dist/admetos-app.json", import.meta.url), JSON.stringify(jobs.manifest, null, 2) + "\n");
