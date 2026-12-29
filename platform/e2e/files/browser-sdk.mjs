// Serve the built SDK's real module graph at the virtual products' HTTPS
// origins. Only these browser modules are available through the fixture.
import { readFile } from "node:fs/promises";

const modules = new Map();
for (const [path, name] of [
  ["/sdk.js", "files.js"],
  ["/file-device-names.js", "file-device-names.js"],
]) {
  const body = await readFile(new URL("../../packages/sdk/dist/" + name, import.meta.url), "utf8");
  modules.set(path, { contentType: "text/javascript", body });
}

export const sdk = (pathname) => modules.get(pathname);
