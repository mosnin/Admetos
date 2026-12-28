import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { isValidName, MiB } from "../formats";

export const limit = { entries: 2000, bytes: 8 * 1024 * MiB, depth: 24, files: 5 * 1024 * MiB };
export type Movement = "push" | "pull" | "both";
export type Kind = "local" | "remote" | "restore" | "localEdit" | "remoteEdit" | "conflict" | "orphan" | "blocked" | "same";
export interface Node {
  path: string;
  folder: boolean;
  bytes: number;
  hash: string;
  updated: number;
  issue?: string;
  suspicious?: boolean;
}
export type Cloud = Node & { id: string; version: string; writable: boolean; parent: string };
export type Last = { path: string; id?: string; version?: string; hash?: string };
export type Row = { path: string; key: string; local?: Node; remote?: Cloud; kind: Kind; allowed: Movement[]; suggest?: Movement; why: string };
export type Mode = "both" | "backup" | "receive";
export type Signals = { local: number; remote: number; changed: number; lost: number; unusual: number; tracked: number };
export const folders = (p: string) => p.split("/").slice(0, -1);
export const leaf = (p: string) => p.split("/").at(-1)!;
export const canonical = (p: string) => p.normalize("NFC").toLowerCase();
export const pathKey = (p: string) => bytesToHex(sha256(new TextEncoder().encode(canonical(p))));
const system =
  /^(?:node_modules|__macosx|thumbs\.db|desktop\.ini|__pycache__|\$recycle\.bin|system volume information|lost\+found|autorun\.inf)$/i;
const secret = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|credentials(?:\.json)?|secrets?\.env|.*\.(?:pfx|p12|key|pem|kdbx|keystore))$/i;
const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const launcher =
  /\.(?:lnk|url|webloc|desktop|app|application|scf|pif|exe|cmd|bat|com|msi|vbs|vbe|ps1|wsf|jar|reg|scr|dll|hta|wsh|crx|dmg|pkg)$/i;
export const encryptedName = (p: string) =>
  /\.(?:encrypted|locked|enciphered|crypt|lockbit|ryk|wncry|wncryt|pay\d+|ransom)$/i.test(p) ||
  /^(?:how_to_(?:decrypt|recover)|decrypt(?:ion)?_instructions|restore_my_files)(?:\..*)?$/i.test(leaf(p));
export function excluded(part: string, rules: string[]) {
  return (
    part.startsWith(".") ||
    part.startsWith("~$") ||
    system.test(part) ||
    secret.test(part) ||
    rules.some((rule) => (rule.startsWith("*.") ? canonical(part).endsWith(rule.slice(1)) : canonical(part) === rule))
  );
}
export function parseExclusions(text: string) {
  const rules = [
    ...new Set(
      text
        .split(",")
        .map((s) => canonical(s.trim()))
        .filter(Boolean),
    ),
  ];
  if (
    rules.length > 20 ||
    rules.some((r) => r.length > 64 || !isValidName(r) || /[?\\/:<>"|]/.test(r) || (r.includes("*") && !/^\*\.[^*]+$/.test(r)))
  )
    throw Error("Enter up to 20 names or extensions separated by commas. Use *.zip for an extension.");
  return rules;
}
export function pathError(path: string) {
  const parts = path.split("/");
  if (path.length > 1500 || parts.length > limit.depth) return "Path exceeds sync limits";
  for (const part of parts) {
    if (
      !isValidName(part) ||
      part !== part.trim() ||
      part.endsWith(".") ||
      new TextEncoder().encode(part).length > 255 ||
      reserved.test(part) ||
      /[?*:|"<>\\\u202a-\u202e\u2066-\u2069\u200b\ufeff]/u.test(part)
    )
      return "Rename for this computer";
    if (excluded(part, []) || launcher.test(part)) return "System, private or executable item";
  }
  return "";
}
export function looksBinary(path: string, bytes: Uint8Array) {
  if (!/\.(?:txt|md|ts|js|log|xml|json|csv|html|css|py|rtf|yaml|yml|tsv)$/i.test(path) || bytes.length < 128) return false;
  if ((bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 254 && bytes[1] === 255)) return false;
  let odd = 0;
  for (const b of bytes) if (b < 9 || (b > 13 && b < 32)) odd++;
  return odd > bytes.length * 0.06;
}
export function anomaly(s: Signals) {
  if (s.unusual > 0) return "Unusual extensions or binary content in text files";
  if (s.lost >= 4 && s.lost >= s.tracked * 0.25) return "Many previously matched files are missing";
  if (s.changed >= 8 && s.changed >= s.tracked * 0.4) return "Many files changed together";
  if (s.changed >= 100 || s.lost >= 50) return "An unusually large group changed";
  return "";
}
export function plan(local: Node[], cloud: Cloud[], agreed: Last[], mode: Mode, writable: boolean) {
  const signals: Signals = { local: 0, remote: 0, lost: 0, changed: 0, unusual: 0, tracked: 0 };
  const prior = new Map(agreed.map((p) => [p.path, p]));
  const seen = new Map<string, { path: string; local?: Node; remote?: Cloud; collision?: boolean }>();
  const index = (list: (Node | Cloud)[], side: "local" | "remote") => {
    for (const entry of list) {
      const key = canonical(entry.path),
        pair = seen.get(key) ?? { path: entry.path };
      if (pair.path !== entry.path || pair[side]) pair.collision = true;
      if (side === "local") pair.local = entry;
      else pair.remote = entry as Cloud;
      seen.set(key, pair);
    }
  };
  index(local, "local");
  index(cloud, "remote");
  const blocked = new Set<string>();
  const rows: Row[] = [];
  // Visit parents before children. A skipped or ambiguous directory cannot
  // become a target just because one of its children was selected.
  for (const [k, pair] of [...seen].sort(([a], [b]) => a.length - b.length || a.localeCompare(b))) {
    const { path, local: l, remote: r } = pair;
    const key = pathKey(path),
      base = prior.get(key);
    const parent = folders(path).join("/");
    const tracked = !!base && !l?.folder && !r?.folder;
    const odd = encryptedName(path) || l?.suspicious === true;
    if (odd) signals.unusual++;
    if (tracked) {
      signals.tracked++;
      if (!l || !r) signals.lost++;
      else if (base.hash && (l.hash !== base.hash || r.hash !== base.hash)) signals.changed++;
    }
    if (l && !l.folder) signals.local++;
    if (r && !r.folder) signals.remote++;
    const destination = parent ? seen.get(canonical(parent))?.remote : undefined;
    const canPush = mode !== "receive" && writable && destination?.writable !== false && r?.writable !== false;
    const canPull = mode !== "backup";
    const add = (kind: Kind, why: string, options: Movement[] = [], suggest?: Movement) => {
      const allowed = options.filter((a) => (a === "push" ? canPush : a === "pull" ? canPull : canPush && canPull));
      if (kind === "blocked" || (!allowed.length && kind !== "same" && (r?.folder || l?.folder))) blocked.add(k);
      rows.push({
        path,
        key,
        ...(l ? { local: l } : {}),
        ...(r ? { remote: r } : {}),
        kind,
        why,
        allowed,
        ...(suggest && allowed.includes(suggest) ? { suggest } : {}),
      });
    };
    const reason = pathError(path) || l?.issue || r?.issue;
    if (blocked.has(canonical(parent))) add("blocked", "Parent folder needs attention");
    else if (odd) add("blocked", "Suspicious change. Check on this device.");
    else if (reason) add("blocked", reason);
    else if (pair.collision) add("blocked", "Duplicate names or capitalization");
    else if (l && r && l.folder !== r.folder) add("blocked", "A file and a folder have the same name");
    else if (l && r && (l.folder || l.hash === r.hash)) add("same", "Up to date");
    else if (!r) {
      if (base) add("orphan", "No longer here in Files. Local copy kept.");
      else add("local", "Only on this device", ["push"], "push");
    } else if (!l) {
      if (base) add("restore", "Missing on this device", ["pull"]);
      else add("remote", "Only in Files", ["pull"], "pull");
    } else if (!base?.hash || base.id !== r.id) add("conflict", "Different contents, no shared version", ["both", "push", "pull"]);
    else if (r.hash === base.hash) add("localEdit", "Edited on this device", ["push", "both"], "push");
    else if (l.hash === base.hash) add("remoteEdit", "Edited in Files", ["pull", "both"], "pull");
    else add("conflict", "Both copies changed", ["both", "push", "pull"]);
  }
  const reason = anomaly(signals);
  return { rows: rows.sort((a, b) => a.path.localeCompare(b.path)), signals, reason };
}

export function sizes(rows: Row[], choices: Map<string, Movement>) {
  let push = 0,
    pull = 0,
    backup = 0,
    updates = 0,
    count = 0;
  for (const row of rows) {
    const action = choices.get(row.key);
    if (!action || !row.allowed.includes(action)) continue;
    count++;
    if (action !== "pull") push += row.local?.bytes ?? 0;
    if (action !== "push") {
      pull += row.remote?.bytes ?? 0;
      if (row.local) backup += row.local.bytes;
    }
    if (row.local && row.remote) updates++;
  }
  return { push, pull, backup, updates, count };
}
