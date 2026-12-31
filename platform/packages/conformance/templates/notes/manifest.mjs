import { mkdir, writeFile } from "node:fs/promises";
import { captureAppContract, formatAppContract } from "@admetos/conformance/review";
import { notes } from "./dist/contract.js";

// Private CI input. Only the manifest goes to the public discovery endpoint.
const contract = formatAppContract(captureAppContract(notes));
const review = new URL("./.admetos/", import.meta.url);
await mkdir(review, { recursive: true, mode: 0o700 });
await writeFile(new URL("contract.v1.json", review), contract, { mode: 0o600 });
await writeFile(new URL("./dist/admetos-app.json", import.meta.url), JSON.stringify(notes.manifest, null, 2) + "\n");
