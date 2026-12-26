import { writeFile } from "node:fs/promises";
import { notes } from "./dist/contract.js";

await writeFile(new URL("./dist/admetos-app.json", import.meta.url), JSON.stringify(notes.manifest, null, 2) + "\n");
