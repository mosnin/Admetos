// Run from a verified, unpacked developer kit. No dependency install is required.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runProject } from "./checks/sdk-project.mjs";

process.exitCode = await runProject(process.argv.slice(2), async () => {
  const data = new URL("./checks/sdk-starters.json", import.meta.url);
  const { version, zod, pattern, max, reserved, files } = JSON.parse(await readFile(data, "utf8"));
  const slug = new RegExp(pattern);
  return {
    version, zod,
    kitPacks: fileURLToPath(new URL("./packs", import.meta.url)),
    validId: id => id.length >= 2 && id.length <= max && slug.test(id) && !reserved.includes(id),
    async read(path) {
      if (!Object.hasOwn(files, path)) throw new Error("Missing template");
      return files[path];
    },
  };
});
