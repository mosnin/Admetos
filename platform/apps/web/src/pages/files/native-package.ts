import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } from "@zip.js/zip.js/index-native.js";
import type { Archive } from "./archive";

export const escapeXml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
export const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const relns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const rel = (id: string, type: string, target: string) =>
  '<Relationship Id="' + id + '" Type="' + relns + "/" + type + '" Target="' + escapeXml(target) + '"/>';
export const relationships = (body: string) =>
  xmlHead + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + "</Relationships>";
export const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf-8", { fatal: true });
export const modelPath = "customXml/admetos-source.xml";
export type Parts = Map<string, Uint8Array>;
function copyArray(b: Uint8Array) {
  return new Uint8Array(b).buffer;
}
export function appendXml(parts: Parts, name: string, closing: string, xml: string) {
  const source = decoder.decode(parts.get(name)!);
  if (!source.includes(closing)) throw Error("Unrecognized Office output.");
  parts.set(name, encoder.encode(source.replace(closing, () => xml + closing)));
}
export async function readParts(a: Archive, ignoreModel = false) {
  const result: Parts = new Map();
  let budget = 24 * 1024 * 1024;
  if (a.entries.size > 512) throw Error("Too many document parts.");
  for (const [name, entry] of a.entries) {
    if (entry.directory || (ignoreModel && name === modelPath)) continue;
    const bytes = await a.read(name, budget);
    budget -= bytes.length;
    result.set(name, bytes);
  }
  return result;
}
async function digest(data: Uint8Array) {
  const array = new Uint8Array(await crypto.subtle.digest("SHA-256", copyArray(data)));
  return Array.from(array, (v) => v.toString(16).padStart(2, "0")).join("");
}
async function fingerprint(parts: Parts, source: string) {
  const manifest = [];
  for (const key of [...parts.keys()].sort()) manifest.push([key, await digest(parts.get(key)!)]);
  return digest(encoder.encode(JSON.stringify([manifest, source])));
}
/** Optional editing model for documents created in Files. A digest detects
 * edits in another application, never treats a package as trusted. Importers
 * must still validate every field. A changed document opens in regular
 * Office preview, never silently saves a stale embedded draft over it. */
export async function pack(parts: Parts, rels: string, kind: string, model: unknown) {
  appendXml(parts, rels, "</Relationships>", rel("rFilesSource", "customXml", "../" + modelPath));
  appendXml(parts, "[Content_Types].xml", "</Types>", '<Override PartName="/' + modelPath + '" ContentType="application/xml"/>');
  const source = JSON.stringify(model);
  const mark = await fingerprint(parts, source);
  parts.set(
    modelPath,
    encoder.encode(xmlHead + '<source xmlns="urn:admetos:files:1" kind="' + kind + '" digest="' + mark + '">' + escapeXml(source) + "</source>"),
  );
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [name, b] of parts) await writer.add(name, new Uint8ArrayReader(b), { level: 6 });
  return copyArray(await writer.close());
}
export async function reopen(a: Archive, kind: string) {
  if (!a.entries.has(modelPath)) return undefined;
  try {
    const xml = decoder.decode(await a.read(modelPath, 8 * 1024 * 1024));
    if (/<!|<\?xml-stylesheet/i.test(xml)) return undefined;
    const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
    if (root.localName !== "source" || root.namespaceURI !== "urn:admetos:files:1" || root.getAttribute("kind") !== kind || root.children.length)
      return undefined;
    const source = root.textContent ?? "";
    const parts = await readParts(a, true);
    if (root.getAttribute("digest") !== (await fingerprint(parts, source))) return undefined;
    return JSON.parse(source) as unknown;
  } catch {
    return undefined;
  }
}
