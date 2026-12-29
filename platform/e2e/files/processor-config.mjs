// Write a test-only local store config with the optional conversion binding.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const cwd = fileURLToPath(new URL("../../apps/drive/", import.meta.url));
const template = await readFile(new URL("store.toml", import.meta.url), "utf8");
await writeFile(
  process.argv[2],
  template
    .replaceAll("../../apps/drive/", cwd)
    .replace('"local-store.ts"', JSON.stringify(fileURLToPath(new URL("local-store.ts", import.meta.url))))
    .replace("[vars]", process.argv.includes("--scanner") ? '[vars]\nFILES_REQUIRE_SCANNER = "1"' : "[vars]") +
    (process.argv.includes("--scanner")
      ? ["SCANNER"]
      : [
          "RENDERER",
          "OCR",
          ...(process.argv.includes("--vision") ? ["VISION"] : []),
          ...(process.argv.includes("--speech") ? ["SPEECH"] : []),
        ]
    )
      .map((k) => '\n[[services]]\nbinding = "FILES_' + k + '"\nservice = "files-test-web"\nentrypoint = "LocalFilesProcessor"\n')
      .join(""),
);
