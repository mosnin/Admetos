import { SaxesParser } from "saxes";
import { DriveError } from "./core/context.js";

export interface DesktopEntry {
  id: string;
  name: string;
  version: string | null;
  bytes: number | null;
  type: string | null;
  created: number;
  modified: number;
}
const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
const known = [
  "resourcetype",
  "displayname",
  "creationdate",
  "getlastmodified",
  "getcontentlength",
  "getcontenttype",
  "getetag",
  "supportedlock",
  "lockdiscovery",
  "current-user-privilege-set",
];
type Property = { uri: string; local: string };

function requested(body: string) {
  const properties: Property[] = [];
  if (!body.trim()) return { mode: "allprop", properties };
  // WebDAV clients request a mix of DAV and vendor properties. Never expand
  // an external entity, read a stylesheet, or echo client XML as markup.
  if (body.length > 8192 || /<!DOCTYPE/i.test(body)) throw new DriveError("invalid", "Unsupported property request");
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0,
    mode = "";
  const reject = () => {
    throw new DriveError("invalid", "Unsupported property request");
  };
  parser.on("doctype", reject);
  parser.on("opentag", (tag) => {
    depth++;
    if (depth === 1) {
      if (tag.uri !== "DAV:" || tag.local !== "propfind") reject();
    } else if (depth === 2) {
      if (tag.uri !== "DAV:") reject();
      if (tag.local === "include" && mode === "allprop") return;
      if (mode || !["allprop", "propname", "prop"].includes(tag.local)) reject();
      mode = tag.local;
    } else if (depth === 3) {
      if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,80}$/.test(tag.local) || tag.uri.length > 256 || properties.length >= 64) reject();
      properties.push({ uri: tag.uri, local: tag.local });
    } else reject();
  });
  parser.on("closetag", () => {
    depth--;
  });
  parser.on("text", (s) => {
    if (s.trim()) reject();
  });
  try {
    parser.write(body).close();
  } catch {
    reject();
  }
  if (!mode) reject();
  return { mode, properties };
}

export const desktopTag = (entry: DesktopEntry) => '"' + (entry.version ?? entry.id + "-" + entry.modified) + '"';
export const modified = (entry: DesktopEntry) => new Date(entry.modified).toUTCString();
export const contentType = (entry: DesktopEntry) =>
  entry.bytes === null
    ? "httpd/unix-directory"
    : entry.type && /^[a-z0-9+_.-]+\/[a-z0-9+_.-]+$/i.test(entry.type)
      ? entry.type
      : "application/octet-stream";
const segment = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
function davResponse(path: string, entry: DesktopEntry, wanted: ReturnType<typeof requested>) {
  const values: Record<string, string> = {
    displayname: xml(entry.name),
    resourcetype: entry.bytes === null ? "<d:collection/>" : "",
    creationdate: new Date(entry.created).toISOString(),
    getlastmodified: modified(entry),
    getcontenttype: xml(contentType(entry)),
    getetag: xml(desktopTag(entry)),
    supportedlock: "",
    lockdiscovery: "",
    "current-user-privilege-set": "<d:privilege><d:read/></d:privilege>",
  };
  if (entry.bytes !== null) values.getcontentlength = String(entry.bytes);
  const properties =
    wanted.mode === "prop" ? wanted.properties : known.filter((k) => Object.hasOwn(values, k)).map((local) => ({ uri: "DAV:", local }));
  const miss: string[] = [],
    ok: string[] = [];
  for (const prop of properties) {
    const name = prop.local;
    if (prop.uri !== "DAV:" || !Object.hasOwn(values, name)) {
      miss.push(prop.uri ? `<x:${name} xmlns:x="${xml(prop.uri)}"/>` : `<${name}/>`);
    } else ok.push(wanted.mode === "propname" || !values[name] ? `<d:${name}/>` : `<d:${name}>${values[name]}</d:${name}>`);
  }
  const block = (code: string, items: string[]) =>
    `<d:propstat><d:prop>${items.join("")}</d:prop><d:status>HTTP/1.1 ${code}</d:status></d:propstat>`;
  return `<d:response><d:href>${xml(path)}</d:href>${ok.length || !miss.length ? block("200 OK", ok) : ""}${miss.length ? block("404 Not Found", miss) : ""}</d:response>`;
}

export function desktopProperties(id: string, segments: string[], entry: DesktopEntry, children: DesktopEntry[], body: string) {
  const wanted = requested(body);
  const root = "/api/files-desktop/" + id + "/";
  const path = root + segments.map(segment).join("/") + (segments.length && entry.bytes === null ? "/" : "");
  const head = '<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">';
  // Keep a vendor's longest list of properties bounded in memory even
  // for a full directory. Respect backpressure from the remote reader.
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(head + davResponse(path, entry, wanted)));
    },
    pull(controller) {
      let part = "";
      while (index < children.length && part.length < 16384) {
        const child = children[index++]!;
        part += davResponse(path + segment(child.name) + (child.bytes === null ? "/" : ""), child, wanted);
      }
      if (index === children.length) part += "</d:multistatus>";
      controller.enqueue(encoder.encode(part));
      if (index === children.length) controller.close();
    },
  });
  return new Response(stream, {
    status: 207,
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
}
