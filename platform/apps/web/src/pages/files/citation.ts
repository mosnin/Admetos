import type { SourcePassage } from "@admetos/contracts";
type Area = NonNullable<SourcePassage["area"]>;
export interface SourcePosition {
  area?: Area;
  timeMs?: number;
  language?: string;
  trackRevision?: number;
  line?: number;
}
export const sourceKeys = ["line", "time", "language", "track", "area"] as const;

function positive(value: string | null) {
  return value && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : undefined;
}

/** A location is an untrusted, optional scroll hint. It neither selects a
 * version nor supplies visible text, and is dropped when the file changes. */
export function sourcePosition(params: URLSearchParams, version?: string): SourcePosition | undefined {
  if (!version || params.get("version") !== version || params.getAll("version").length !== 1) return;
  if (sourceKeys.some((k) => params.getAll(k).length > 1)) return;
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
  return region !== null || time !== null ? position : undefined;
}

export function positionQuery(at?: SourcePosition) {
  const p = new URLSearchParams();
  if (at?.line) p.set("line", String(at.line));
  if (at?.timeMs !== undefined) p.set("time", String(at.timeMs));
  if (at?.language) p.set("language", at.language);
  if (at?.trackRevision) p.set("track", String(at.trackRevision));
  if (at?.area) p.set("area", [at.area.x, at.area.y, at.area.width, at.area.height].join("."));
  return p.size ? "&" + p : "";
}

export function locationLabel(p: SourcePassage) {
  const time = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  };
  if (p.area) return p.timeMs === undefined ? "Image region" : time(p.timeMs) + " · On-screen text";
  if (p.timeMs === undefined) return "Line " + p.line;
  const range = time(p.timeMs) + (p.endMs !== undefined && p.endMs > p.timeMs ? "–" + time(p.endMs) : "");
  return range + " · " + p.language + " captions" + (p.trackRevision ? " r" + p.trackRevision : "");
}
