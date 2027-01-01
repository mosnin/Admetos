import { SaxesParser } from "saxes";
import { openArchive, safePath } from "./archive";
import { MiB } from "./formats";

type Chapter = { title: string; text: string };
export type Book = { title: string; author: string; chapters: Chapter[]; skipped: number };
export type BookResult = { book: Book } | { problem: "protected" | "limit" | "unavailable" };

class Limit extends Error {}
function guard(ok: unknown): asserts ok {
  if (!ok) throw new Limit();
}
function invalid(): never {
  throw new Error("Unsupported EPUB");
}
const compact = (s: string) => s.replace(/\s+/gu, " ").trim();
const decode = (bytes: Uint8Array) => {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
};

// References name ZIP entries. They never become a URL or enter the DOM.
function pathOf(base: string, ref: string) {
  if (!ref || ref.length > 2048 || /[?#\\:]|[^ -\u{10ffff}]/u.test(ref) || ref.startsWith("/")) return;
  const parts = base.split("/").slice(0, -1);
  for (const segment of ref.split("/")) {
    if (segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return;
      parts.pop();
      continue;
    }
    const name = decodeURIComponent(segment);
    if (!name || name === "." || name === ".." || /[\\/:?#]|[^ -\u{10ffff}]/u.test(name)) return;
    parts.push(name);
  }
  const target = parts.join("/");
  if (safePath(target)) return target;
}

type Events = {
  open?: (name: string, attrs: Record<string, string>, stack: string[]) => void;
  close?: (name: string, stack: string[]) => void;
  text?: (s: string, stack: string[]) => void;
};
type Budget = { nodes: number; expanded: number; remaining: number };
function xml(bytes: Uint8Array, budget: Budget, root: string, events: Events) {
  const stack: string[] = [];
  const parser = new SaxesParser({ xmlns: false });
  // EPUB 2 often includes an XHTML public identifier. Do not accept
  // internal subsets or custom entities. Saxes never loads a DTD.
  parser.on("doctype", (value) => {
    if (root !== "html" || value.length > 512 || !/^\s*html(?:\s+PUBLIC\s+"[^"<>[\]]+"\s+"[^"<>[\]]+")?\s*$/i.test(value)) invalid();
  });
  Object.assign(parser.ENTITIES, {
    nbsp: " ",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    lsquo: "‘",
    rsquo: "’",
    ldquo: "“",
    rdquo: "”",
    copy: "©",
    reg: "®",
    bull: "•",
  });
  parser.on("opentag", (tag) => {
    guard(stack.length < 96 && --budget.nodes >= 0 && Object.keys(tag.attributes).length <= 128);
    const name = tag.name.split(":").at(-1)!.toLowerCase();
    if (!stack.length && name !== root) invalid();
    stack.push(name);
    if (tag.attributes["xml:base"] != null) invalid();
    events.open?.(name, tag.attributes, stack);
  });
  const add = (s: string) => events.text?.(s, stack);
  parser.on("text", add);
  parser.on("cdata", add);
  parser.on("closetag", () => events.close?.(stack.pop()!, stack));
  parser.write(decode(bytes)).close();
}

function publication(bytes: Uint8Array, budget: Budget) {
  const manifest = new Map<string, string>();
  const spine: string[] = [];
  let title = "",
    author = "",
    reading = "";
  xml(bytes, budget, "package", {
    open(name, a, stack) {
      const parent = stack.at(-2);
      if (parent === "manifest" && name === "item") {
        guard(manifest.size < 4096);
        if (!a.id || manifest.has(a.id)) invalid();
        manifest.set(a.id, ["application/xhtml+xml", "text/html"].includes(a["media-type"] ?? "") ? (a.href ?? "") : "");
      }
      if (parent === "spine" && name === "itemref") {
        guard(spine.length < 500);
        if (!a.idref) invalid();
        spine.push(a.idref);
      }
      if (parent === "metadata" && ((name === "title" && !title) || (name === "creator" && !author))) reading = name;
    },
    text(value) {
      if (reading === "title" && title.length < 300) title += value.slice(0, 300);
      if (reading === "creator" && author.length < 200) author += value.slice(0, 200);
    },
    close(name) {
      if (name === reading) reading = "";
    },
  });
  if (!spine.length) invalid();
  return { title: compact(title).slice(0, 300), author: compact(author).slice(0, 200), paths: spine.map((id) => manifest.get(id)) };
}

const inactive = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "object",
  "iframe",
  "audio",
  "video",
  "canvas",
  "svg",
  "math",
  "form",
  "button",
  "select",
  "textarea",
]);
const blocks = new Set([
  "p",
  "div",
  "article",
  "section",
  "aside",
  "blockquote",
  "pre",
  "li",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "tr",
  "figure",
  "figcaption",
  "dl",
  "dt",
  "dd",
]);
function chapter(bytes: Uint8Array, budget: Budget): Chapter {
  const lines: string[] = [];
  let ignored = 0,
    body = false,
    buffer = "",
    heading = "",
    title = "";
  const flush = () => {
    const line = compact(buffer);
    if (line) lines.push(line);
    buffer = "";
  };
  xml(bytes, budget, "html", {
    open(name, a, stack) {
      if (ignored) return;
      if (inactive.has(name) || a.hidden !== undefined || a["aria-hidden"] === "true") {
        ignored = stack.length;
        return;
      }
      if (name === "body") body = true;
      if (!body) return;
      if (blocks.has(name)) flush();
      if (name === "img" && a.alt) buffer += " " + a.alt + " ";
      if (name === "li") buffer = "• ";
      if (name === "th" || name === "td") buffer += " ";
    },
    text(s, stack) {
      if (ignored) return;
      if (!body) {
        if (stack.at(-1) === "title" && title.length < 180) title += s.slice(0, 180);
        return;
      }
      buffer += s;
    },
    close(name, stack) {
      if (ignored) {
        if (ignored > stack.length) ignored = 0;
        return;
      }
      if (!body) return;
      if (!heading && /^h[1-6]$/.test(name)) heading = compact(buffer).slice(0, 180);
      if (blocks.has(name) || name === "body") flush();
      if (name === "body") body = false;
    },
  });
  const text = lines.join("\n\n");
  budget.remaining -= text.length;
  guard(budget.remaining >= 0);
  return { title: heading || compact(title).slice(0, 180), text };
}

/** Text only, in publication order. Read no embedded scripts, fonts,
 * styles, covers or media. Fail closed on rights/encryption metadata. */
export async function parseBook(bytes: ArrayBuffer): Promise<BookResult> {
  try {
    guard(bytes.byteLength <= 24 * MiB);
    const archive = await openArchive(bytes);
    try {
      for (const [path, entry] of archive.entries) {
        if (entry.encrypted || /^META-INF\/(?:rights|encryption)\.xml$/i.test(path)) return { problem: "protected" };
      }
      const budget = { nodes: 220000, expanded: 12 * MiB, remaining: 6 * MiB };
      const read = async (path: string, limit: number) => {
        const entry = archive.entries.get(path);
        if (!entry || entry.directory || entry.symlink) invalid();
        guard(entry.uncompressedSize <= limit && entry.compressedSize <= limit + 1024 && (budget.expanded -= entry.uncompressedSize) >= 0);
        return archive.read(path, limit);
      };
      if (decode(await read("mimetype", 64)).trim() !== "application/epub+zip") invalid();
      let path: string | undefined;
      xml(await read("META-INF/container.xml", 64 * 1024), budget, "container", {
        open(name, a, stack) {
          if (!path && name === "rootfile" && stack.at(-2) === "rootfiles" && a["media-type"] === "application/oebps-package+xml")
            path = pathOf("", a["full-path"] ?? "");
        },
      });
      if (!path) invalid();
      const { title, author, paths } = publication(await read(path, MiB), budget);
      const chapters: Chapter[] = [];
      const seen = new Set<string>();
      for (const ref of paths) {
        const target = ref && pathOf(path, ref);
        if (!target || seen.has(target)) continue;
        seen.add(target);
        const section = chapter(await read(target, 2 * MiB), budget);
        if (section.text) chapters.push(section);
      }
      if (!chapters.length) invalid();
      return { book: { title, author, chapters, skipped: paths.length - chapters.length } };
    } finally {
      await archive.close();
    }
  } catch (error) {
    return { problem: error instanceof Limit ? "limit" : "unavailable" };
  }
}
