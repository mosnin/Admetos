import { Schema, type Node as Doc, type NodeSpec, type MarkSpec } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";
import { parseLink, linkPath } from "../attachments";

export type WriterSource = { kind: "blank" } | { kind: "native"; doc: Doc } | { kind: "copy"; lines: string[] };
export const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const rules = {
  depth: 16,
  nodes: 20000,
  text: 350000,
  pages: 500,
  pictures: 48,
  cells: 4000,
  columns: 16,
  rows: 200,
  bytes: 5 * 1024 * 1024,
};
const colors = ["#202735", "#596379", "#234e94", "#246655", "#9d432a", "#8d397c", "#6943ac", "#bd2332"] as const;
export const palette: readonly string[] = colors;
export const aligns = ["left", "center", "right", "justify"];
const align = { align: { default: "left", validate: oneOf(aligns) } };
function oneOf(values: readonly (string | number)[]) {
  return (v: unknown) => {
    if (!values.some((x) => x === v)) throw Error("Unexpected style.");
  };
}
function validText(s: unknown, max = rules.text): s is string {
  return typeof s === "string" && s.length <= max && !/[\x00-\x08\x0b-\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]/u.test(s);
}
export function cleanHref(href: unknown): string | undefined {
  if (!validText(href, 1800) || /[\x00-\x20\\]/.test(href)) return;
  if (href.startsWith("/files?")) {
    const file = parseLink(href, "https://files.invalid", "");
    if (file && linkPath(file) === href) return href;
    return;
  }
  if (!/^https:\/\//i.test(href)) return;
  try {
    const u = new URL(href);
    if (u.protocol === "https:" && u.hostname && !u.username && !u.password && u.href.length <= 1800) return u.href;
  } catch {
    /* invalid URL */
  }
}
import {validPicture} from "../native-picture";
export {validPicture} from "../native-picture";
const byTag = (tag: string): NodeSpec => ({
  group: "block",
  attrs: align,
  content: "inline*",
  parseDOM: [{ tag }],
  toDOM: (n) => [tag, { "data-align": n.attrs.align }, 0],
});
const list = (tag: string): NodeSpec => ({ group: "block", content: "list_item+", parseDOM: [{ tag }], toDOM: () => [tag, 0] });
const mark = (tag: string): MarkSpec => ({ parseDOM: [{ tag }], toDOM: () => [tag, 0] });
export const paper = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: byTag("p"),
    heading: {
      ...byTag("h1"),
      defining: true,
      attrs: { ...align, level: { default: 1, validate: oneOf([1, 2, 3]) } },
      parseDOM: [1, 2, 3].map((level) => ({ tag: "h" + level, attrs: { level } })),
      toDOM: (n) => ["h" + n.attrs.level, { "data-align": n.attrs.align }, 0],
    },
    quote: { ...byTag("blockquote"), defining: true },
    bullet_list: list("ul"),
    ordered_list: list("ol"),
    list_item: {
      content: "paragraph (paragraph | bullet_list | ordered_list)*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },
    ...tableNodes({ tableGroup: "block", cellContent: "paragraph+", cellAttributes: {} }),
    figure: {
      atom: true,
      group: "block",
      draggable: false,
      attrs: {
        src: {
          validate: (v) => {
            if (!validPicture(v)) throw Error("Choose a smaller PNG image.");
          },
        },
        alt: {
          validate: (v) => {
            if (!validText(v, 300) || !v.trim()) throw Error("Include a description for every image.");
          },
        },
        size: { default: 75, validate: oneOf([25, 50, 75, 100]) },
        align: { default: "center", validate: oneOf(["left", "right", "center"]) },
      },
      toDOM: (n) => [
        "figure",
        { "data-align": n.attrs.align },
        ["img", { src: n.attrs.src, alt: n.attrs.alt, width: n.attrs.size + "%", draggable: "false" }],
      ],
    },
    page_break: {
      group: "block",
      atom: true,
      toDOM: () => ["hr", { class: "writer-page-break", "aria-label": "Page break", role: "separator" }],
    },
    rule: { group: "block", atom: true, parseDOM: [{ tag: "hr" }], toDOM: () => ["hr"] },
    hard_break: { inline: true, group: "inline", selectable: false, parseDOM: [{ tag: "br" }], toDOM: () => ["br"] },
    text: { group: "inline" },
  },
  marks: {
    link: {
      attrs: {
        href: {
          validate: (v) => {
            if (!cleanHref(v)) throw Error("Use an HTTPS link or a link from Files.");
          },
        },
      },
      inclusive: false,
      toDOM: (m) => [
        "a",
        { href: cleanHref(m.attrs.href) ?? "", target: "_blank", rel: "noopener noreferrer nofollow", title: m.attrs.href },
        0,
      ],
    },
    bold: mark("strong"),
    italic: mark("em"),
    underline: mark("u"),
    strike: mark("s"),
    code: mark("code"),
    highlight: mark("mark"),
    color: { attrs: { ink: { validate: oneOf(colors) } }, toDOM: (m) => ["span", { style: "color:" + m.attrs.ink }, 0] },
  },
});
export function paragraph(text = "", level = 0) {
  return paper.node(level ? "heading" : "paragraph", level ? { level } : null, text ? [paper.text(text)] : undefined);
}
export function table(rows = 3, cols = 3, values: string[][] = []): Doc {
  return paper.node(
    "table",
    null,
    Array.from({ length: rows }, (_, r) =>
      paper.node(
        "table_row",
        null,
        Array.from({ length: cols }, (_, c) => paper.node(r ? "table_cell" : "table_header", null, [paragraph(values[r]?.[c] ?? "")])),
      ),
    ),
  );
}
export function template(kind: "blank" | "brief" | "minutes" | "report") {
  const h = (s: string) => paragraph(s, 2);
  const p = (s: string) => paragraph(s);
  const sections =
    kind === "brief"
      ? [
          paragraph("Project brief", 1),
          p("Owner · Team · Delivery date"),
          h("Goal"),
          p("What outcome will we measure?"),
          h("Scope"),
          p(""),
          h("Milestones"),
          table(4, 3, [["Milestone", "Owner", "Due date"]]),
          h("Related files"),
          p(""),
        ]
      : kind === "minutes"
        ? [
            paragraph("Meeting notes", 1),
            p("Date · Attendees"),
            h("Decisions"),
            p(""),
            h("Follow-up"),
            table(4, 3, [["Action", "Owner", "Deadline"]]),
            h("References"),
            p(""),
          ]
        : kind === "report"
          ? [
              paragraph("Status report", 1),
              p("Reporting period · Author"),
              h("Progress"),
              p(""),
              h("Risks"),
              table(3, 2, [["Risk", "Response"]]),
              h("Next steps"),
              p(""),
            ]
          : [p("")];
  return paper.node("doc", null, sections);
}
export function checkDocument(doc: Doc) {
  let total = 0,
    letters = 0,
    pictures = 0,
    cells = 0,
    pages = 1;
  function next(n: Doc, depth: number, lists: number) {
    if (depth > rules.depth || lists > 8 || ++total > rules.nodes) throw Error("Simplify this document or divide it into sections.");
    if (n.isText && (!validText(n.text) || (letters += n.text!.length) > rules.text))
      throw Error("Use up to 350,000 characters without control codes.");
    switch (n.type.name) {
      case "page_break":
        if (++pages > rules.pages) throw Error("Use fewer page breaks.");
        break;
      case "figure":
        if (++pictures > rules.pictures) throw Error("Add up to 48 images.");
        break;
      case "table": {
        if (n.childCount > rules.rows || !n.childCount || n.firstChild!.childCount > rules.columns || !n.firstChild!.childCount)
          throw Error("Each table holds up to 200 rows and 16 columns.");
        n.forEach((row) => {
          if (row.childCount !== n.firstChild!.childCount) throw Error("Table rows must have the same number of columns.");
        });
        break;
      }
      case "table_cell":
      case "table_header":
        if (++cells > rules.cells || n.attrs.colspan !== 1 || n.attrs.rowspan !== 1 || n.attrs.colwidth != null)
          throw Error("Use simple tables with up to 4,000 cells.");
        break;
      case "bullet_list":
      case "ordered_list":
        lists++;
        break;
    }
    n.forEach((child) => next(child, depth + 1, lists));
  }
  if (doc.type !== paper.nodes.doc) throw Error("Invalid document.");
  next(doc, 0, 0);
  doc.check();
  if (new TextEncoder().encode(JSON.stringify(doc.toJSON())).length > rules.bytes)
    throw Error("Keep the document and its pictures under 5 MiB.");
  return doc;
}
export function parseWriter(raw: unknown): Doc {
  if (typeof raw !== "object" || !raw || !("version" in raw) || raw.version !== 1 || !("body" in raw)) throw Error("Invalid document.");
  let count = 0;
  function bound(v: unknown, depth: number) {
    if (
      !v ||
      typeof v !== "object" ||
      !("type" in v) ||
      typeof v.type !== "string" ||
      !Object.hasOwn(paper.nodes, v.type) ||
      depth > rules.depth ||
      ++count > rules.nodes
    )
      throw Error("Invalid document.");
    if ("content" in v) {
      if (!Array.isArray(v.content)) throw Error("Invalid content.");
      for (const child of v.content) bound(child, depth + 1);
    }
    if ("marks" in v) {
      if (
        !Array.isArray(v.marks) ||
        v.marks.length > 8 ||
        v.marks.some((m) => !m || typeof m !== "object" || typeof m.type !== "string" || !Object.hasOwn(paper.marks, m.type))
      )
        throw Error("Invalid style.");
    }
  }
  bound(raw.body, 0);
  return checkDocument(paper.nodeFromJSON(raw.body));
}
export const writerData = (doc: Doc) => ({ version: 1, body: doc.toJSON() });
export function initial(source: WriterSource, recovered?: string) {
  if (recovered !== undefined) return parseWriter(JSON.parse(recovered));
  if (source.kind === "native") return checkDocument(source.doc);
  if (source.kind === "copy")
    return checkDocument(paper.node("doc", null, source.lines.length ? source.lines.map((t) => paragraph(t)) : [paragraph()]));
  return template("blank");
}
