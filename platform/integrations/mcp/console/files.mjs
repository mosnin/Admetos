import { distinctJson } from "../../../packages/conformance/src/mcp-json.ts";

export const encode = value => new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" });

export async function readBytes(file, limit) {
  if (file.size < 2 || file.size > limit) throw Error();
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw Error();
  return new Uint8Array(bytes);
}

export async function readJson(file, limit) {
  return distinctJson(await readBytes(file, limit));
}

export function download(name, blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
