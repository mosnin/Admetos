import type { SubtitleCue } from "@admetos/contracts";
const maxMS = 7 * 86400000;
export const importLimit = 512 * 1024;
export const vttLanguage = /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i;

function timestamp(token: string) {
  const match = /^(?:(\d{2,3}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(token);
  if (!match) return NaN;
  return ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
}
function time(ms: number) {
  const fmt = (s: number) => String(Math.floor(s)).padStart(2, "0");
  return fmt(ms / 3600000) + ":" + fmt((ms / 60000) % 60) + ":" + fmt((ms / 1000) % 60) + "." + String(ms % 1000).padStart(3, "0");
}
const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&lrm;": "\u200e", "&rlm;": "\u200f", "&nbsp;": "\u00a0" };
/** Store plain text. Never pass imported markup to a media element or an HTML parser. */
export function parseVtt(file: string): SubtitleCue[] {
  if (new TextEncoder().encode(file).length > importLimit) throw new Error("Choose a WebVTT file smaller than 512 KiB.");
  const parts = file
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n(?:[\t ]*\n)+/);
  const header = parts.shift()!;
  if (!/^WEBVTT(?:\s|$)/.test(header) || header.includes("-->")) throw new Error("Start with WEBVTT and a blank line.");
  const cues: SubtitleCue[] = [];
  for (const block of parts) {
    if (/^(?:NOTE(?:\s|$)|(?:REGION|STYLE)(?:\n|$))/.test(block)) continue;
    const lines = block.split("\n");
    if (!lines[0]?.includes("-->")) lines.shift();
    const match = /^\s*(\S+)[\t ]+-->[\t ]+(\S+)(?:[\t ]+[^<>]*)?$/.exec(lines.shift() ?? "");
    const n = cues.length + 1;
    if (n > 4000) throw new Error("Use at most 4,000 captions in each language.");
    const start = timestamp(match?.[1] ?? ""),
      end = timestamp(match?.[2] ?? "");
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || end > maxMS || start < (cues.at(-1)?.start ?? 0))
      throw new Error("Check timing and order at caption " + n + ".");
    const text = lines
      .join("\n")
      .replace(/<\/?(?:b|i|u|c|v|lang|ruby|rt)(?:[.\s][^<>\n]*)?>|<[\d.:]+>/gi, "")
      .replace(/&(?:amp|gt|lt|lrm|rlm|nbsp);/g, (m) => entities[m]!)
      .trim();
    if (!text || text.length > 2000 || /-->|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
      throw new Error("Check the text at caption " + n + ".");
    cues.push({ start, end, text });
  }
  if (!cues.length) throw new Error("Add at least one timed caption.");
  if (new TextEncoder().encode(JSON.stringify(cues)).length > 256 * 1024) throw new Error("Captions exceed 256 KiB. Shorten this track.");
  return cues;
}
export const cueText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export function writeVtt(cues: SubtitleCue[]) {
  return "WEBVTT\n\n" + cues.map((c) => time(c.start) + " --> " + time(c.end) + "\n" + cueText(c.text)).join("\n\n") + "\n";
}
