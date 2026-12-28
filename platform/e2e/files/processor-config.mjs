// Write a test-only local store config with the optional conversion binding.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const cwd = fileURLToPath(new URL("../../apps/drive/", import.meta.url));
const template = await readFile(new URL("store.toml", import.meta.url), "utf8");
await writeFile(
  process.argv[2],
  template.replaceAll("../../apps/drive/", cwd) +
    ["RENDERER", "OCR"]
      .map((k) => '\n[[services]]\nbinding = "FILES_' + k + '"\nservice = "files-test-web"\nentrypoint = "LocalFilesProcessor"\n')
      .join(""),
);
