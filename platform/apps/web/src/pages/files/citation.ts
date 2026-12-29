import type { FileTextLocation, SourcePassage } from "@admetos/contracts";
import { columnLabel } from "./table";
type Area = NonNullable<SourcePassage["area"]>;
export interface SourcePosition {
  location?: FileTextLocation;
  area?: Area;
  timeMs?: number;
  language?: string;
  trackRevision?: number;
  trackStamp?: string;
  line?: number;
  bytes?: SourcePassage["bytes"];
}
const documentKeys = ["worksheet", "paragraph", "slide", "page"] as const;
export const sourceKeys = [
  "line",
  "time",
  "language",
  "track",
  "trackStamp",
  "area",
  ...documentKeys,
  "cell",
  "atByte",
  "byteCount",
] as const;

function positive(value: string | null) {
  return value && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : undefined;
}

/** A location is an untrusted, optional scroll hint. It neither selects a
 * version nor supplies visible text, and is dropped when the file changes. */
export function sourcePosition(params: URLSearchParams, version?: string): SourcePosition | undefined {
  if (!version || params.get("version") !== version || params.getAll("version").length !== 1) return;
  if (sourceKeys.some((k) => params.getAll(k).length > 1)) return;
  const kind = documentKeys.find((k) => params.has(k));
  if (kind) {
    if (sourceKeys.some((key) => key !== kind && !(kind === "worksheet" && key === "cell") && params.has(key))) return;
    const number = positive(params.get(kind));
    if (!number || number > 100000) return;
    if (kind !== "worksheet") return { location: { kind, number } };
    const location: FileTextLocation = { kind, number, name: "" };
    if (params.has("cell")) {
      const address = /^([1-9]\d{0,6})\.([1-9]\d{0,4})$/.exec(params.get("cell") ?? "");
      if (!address || Number(address[1]) > 1048576 || Number(address[2]) > 16384) return;
      location.cell = { row: Number(address[1]) - 1, column: Number(address[2]) - 1 };
    }
    return { location };
  }
  if (params.has("cell")) return;
  if (params.has("atByte") || params.has("byteCount")) {
    if (sourceKeys.some((k) => k !== "line" && k !== "atByte" && k !== "byteCount" && params.has(k))) return;
    const offset = params.get("atByte") ?? "",
      length = positive(params.get("byteCount")),
      line = positive(params.get("line"));
    if (!line || !/^(0|[1-9][0-9]{0,9})$/.test(offset) || !length || length > 2048 || Number(offset) + length > 5 * 1024 ** 3) return;
    return { line, bytes: { offset: Number(offset), length } };
  }
  if (params.has("line")) {
    const line = positive(params.get("line"));
    return line && !sourceKeys.slice(1).some((k) => params.has(k)) ? { line } : undefined;
  }
  const position: SourcePosition = {};
  const time = params.get("time");
  if (time !== null) {
    if (!/^(?:0|[1-9][0-9]{0,9})$/.test(time)) return;
    position.timeMs = Number(time);
  }
  const region = params.get("area");
  if (region !== null) {
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,5}\.\d{1,5}$/.test(region) || params.has("language") || params.has("track")) return;
    const [x, y, width, height] = region.split(".").map(Number) as [number, number, number, number];
    if (!width || !height || x + width > 10000 || y + height > 10000) return;
    position.area = { x, y, width, height };
  }
  if (params.has("language")) {
    const language = params.get("language");
    if (time === null || !language || !/^[a-z0-9-]{1,35}$/i.test(language)) return;
    position.language = language;
  }
  if (params.has("track")) {
    const revision = positive(params.get("track"));
    if (!revision || !position.language) return;
    position.trackRevision = revision;
  }
  if (params.has("trackStamp")) {
    const stamp = params.get("trackStamp");
    if (!position.trackRevision || !stamp || !/^(legacy|[0-9a-f]{32})$/.test(stamp)) return;
    position.trackStamp = stamp;
  }
  return region !== null || time !== null ? position : undefined;
}

export function positionQuery(at?: SourcePosition) {
  const p = new URLSearchParams();
  if (at?.location) {
    const hit = at.location;
    p.set(hit.kind, String(hit.number));
    if (hit.kind === "worksheet" && hit.cell) p.set("cell", hit.cell.row + 1 + "." + (hit.cell.column + 1));
    return "&" + p;
  }
  if (at?.line) p.set("line", String(at.line));
  if (at?.line && at.bytes) {
    p.set("atByte", String(at.bytes.offset));
    p.set("byteCount", String(at.bytes.length));
  }
  if (at?.timeMs !== undefined) p.set("time", String(at.timeMs));
  if (at?.language) p.set("language", at.language);
  if (at?.trackRevision) p.set("track", String(at.trackRevision));
  if (at?.trackRevision && at.trackStamp) p.set("trackStamp", at.trackStamp);
  if (at?.area) p.set("area", [at.area.x, at.area.y, at.area.width, at.area.height].join("."));
  return p.size ? "&" + p : "";
}

export function textLocationLabel(at: FileTextLocation) {
  if (at.kind === "worksheet") {
    const address = at.cell ? " · " + columnLabel(at.cell.column) + (at.cell.row + 1) : "";
    return (at.name || "Sheet " + at.number) + address;
  }
  return (at.kind === "page" ? "Page " : at.kind === "slide" ? "Slide " : "Paragraph ") + at.number;
}

export function locationLabel(p: SourcePassage) {
  if (p.location) return textLocationLabel(p.location);
  const time = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  };
  if (p.area) return p.timeMs === undefined ? "Image region" : time(p.timeMs) + (p.detection ? " · Object region" : " · On-screen text");
  if (p.timeMs === undefined) return "Line " + p.line;
  const range = time(p.timeMs) + (p.endMs !== undefined && p.endMs > p.timeMs ? "–" + time(p.endMs) : "");
  return range + " · " + p.language + " captions" + (p.trackRevision ? " r" + p.trackRevision : "");
}
