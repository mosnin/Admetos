import { mkdir, copyFile } from "node:fs/promises";
const root = new URL("./", import.meta.url);
await mkdir(new URL("dist/", root), { recursive: true });
await copyFile(new URL("../accounts.mjs", root), new URL("dist/worker.mjs", root));
