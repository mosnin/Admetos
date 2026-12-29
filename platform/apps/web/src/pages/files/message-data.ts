import PostalMime, { type Address } from "postal-mime";
import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { safePath } from "./archive-path";

const MiB = 1024 * 1024;
const textLimit = MiB;
const plain = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "");
const line = (value?: string) =>
  plain(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
const ignored = new Set(
  "head title style script template noscript iframe frameset frame form object embed button textarea input select svg math audio video canvas applet".split(
    " ",
  ),
);
const breaks = new Set(
  "address article aside blockquote br dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main ol p pre section summary table tr ul".split(
    " ",
  ),
);

/** Build plain text without a browser DOM. No attributes or markup reach
 * the reader, including redirects, tracking pixels, scripts and CID links. */
export function messageText(html: string) {
  if (html.length > textLimit) throw new Error("Long message");
  const root = parse(html);
  const pieces: string[] = [];
  let seen = 0;
  const newline = () => pieces.push("\n");
  const walk = (node: Tree.Node, depth: number) => {
    if (++seen > 35000 || depth > 70) throw new Error("Complex message");
    if (node.nodeName === "#text" && "value" in node) {
      pieces.push(node.value.replace(/\s+/g, " "));
      return;
    }
    if (!("childNodes" in node)) return;
    const tag = node.nodeName;
    if (ignored.has(tag) || ("attrs" in node && node.attrs.some((a) => a.name === "hidden"))) return;
    if (breaks.has(tag)) newline();
    for (const child of node.childNodes) walk(child, depth + 1);
    if (tag === "td" || tag === "th") pieces.push("\t");
    if (breaks.has(tag)) newline();
  };
  walk(root, 0);
  return plain(pieces.join(""))
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
}

function person(a: Address): string {
  if (a.group) return line(a.name) + " (" + a.group.map(person).join(", ") + ")";
  const name = line(a.name);
  const address = line(a.address);
  return name && address && name !== address ? name + " <" + address + ">" : address || name;
}
const list = (addresses?: Address[]) => (addresses ?? []).map(person).filter(Boolean).join(", ");

// A message filename describes one file, never a path. Keep the original
// bytes, use a neutral name for an unsafe attachment and disambiguate
// equivalent, repeated names before passing them to the archive controls.
function uniqueName(value: string | null, index: number, known: Set<string>, message: boolean) {
  const raw = value?.normalize("NFC").trim() ?? "";
  const safe = !!raw && !/[\\/\u202a-\u202e\u2066-\u2069]/u.test(raw) && safePath(raw);
  const fallback = (message ? "Message " : "Attachment ") + index + (message ? ".eml" : ".bin");
  const name = safe ? raw : fallback;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 20 ? name.slice(dot) : "";
  const base = ext ? name.slice(0, dot) : name;
  let candidate = name;
  for (let i = 2; known.has(candidate.toLowerCase()); i++) {
    candidate = Array.from(base).slice(0, 106).join("") + " (" + i + ")" + ext;
  }
  known.add(candidate.toLowerCase());
  return { name: candidate, renamed: !safe || candidate !== raw };
}

export async function parseMessage(bytes: ArrayBuffer) {
  if (!bytes.byteLength || bytes.byteLength > 16 * MiB) throw new Error("Message size");
  const mail = await PostalMime.parse(bytes, {
    forceRfc822Attachments: true,
    maxRfc822NestingDepth: 0,
    attachmentEncoding: "arraybuffer",
    maxHeadersSize: 64 * 1024,
    maxNestingDepth: 12,
    maxPartCount: 160,
  });
  if (!mail.headers.some((h) => ["subject", "from", "sender", "message-id", "to", "date"].includes(h.key)))
    throw new Error("Missing message headers");
  if (mail.attachments.length > 100) throw new Error("Too many attachments");
  const names = new Set<string>();
  let size = 0;
  const attachments = mail.attachments.map((part, i) => {
    if (!(part.content instanceof ArrayBuffer)) throw new Error("Unsupported attachment");
    size += part.content.byteLength;
    if (size > 16 * MiB) throw new Error("Message size");
    return { ...uniqueName(part.filename, i + 1, names, part.mimeType === "message/rfc822"), bytes: part.content };
  });
  const hasText = !!mail.text?.trim();
  const body = hasText
    ? plain(mail.text!.slice(0, textLimit)).replace(/\r\n?/g, "\n").trim()
    : messageText((mail.html ?? "").slice(0, textLimit));
  const from = mail.from ? person(mail.from) : mail.sender ? person(mail.sender) : "";
  return {
    subject: line(mail.subject) || "No subject",
    from,
    to: list(mail.to),
    cc: list(mail.cc),
    bcc: list(mail.bcc),
    reply: list(mail.replyTo),
    sender: mail.sender ? person(mail.sender) : "",
    date: line(mail.date),
    messageId: line(mail.messageId),
    body,
    converted: !hasText && !!mail.html,
    truncated: (hasText ? mail.text!.length : (mail.html?.length ?? 0)) > textLimit,
    attachments,
  };
}
export type SavedMessage = Awaited<ReturnType<typeof parseMessage>>;
