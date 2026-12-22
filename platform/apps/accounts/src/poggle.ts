import { shell } from "./dashboard.js";
import { esc } from "./pages.js";
import { button, emptyState, input, panel, primaryLink, row, rows, segmented, view } from "./ui.js";

const areas = ["Platform", "Products", "Pro"] as const;
type Note = {
  slug: string;
  title: string;
  area: typeof areas[number];
  summary: string;
  next: string;
  sources: { title: string; url: string; revision: number }[];
};
type Collection = { date: string; notes: Note[] };

// An optional, private projection of an importable Poggle box. The account
// database never holds the notes. No authority to install an app or run a tool.
export type PoggleReader = (organization: string, subject: string, download: boolean) => Promise<string | null>;

export function poggleReader(db: D1Database): PoggleReader {
  return async (organization, subject, download) => {
    const column = download ? "archive" : "collection";
    return db.prepare(`SELECT ${column} FROM poggle_boxes WHERE organization = ? AND subject = ?`)
      .bind(organization, subject).first<string>(column);
  };
}

export function pogglePage(data: string, org: string, params: URLSearchParams): Response {
  const { date, notes } = JSON.parse(data) as Collection;
  const options = { owner: true, current: "products", org };
  const product = "/dashboard/products/poggle?org=" + encodeURIComponent(org);
  const base = product + "&view=context";
  const area = areas.find(a => a === params.get("area"));
  const path = area ? base + "&area=" + area : base;
  const query = (params.get("q") ?? "").trim().slice(0, 100);
  const needle = query.toLowerCase();
  const groups = areas.map(name => ({
    name,
    items: notes.filter(n => n.area === name && (!needle ||
      [n.title, n.summary, n.next, ...n.sources.map(s => s.title)].some(s => s.toLowerCase().includes(needle)))),
  }));
  const selected = params.get("note");
  if (selected) {
    const note = notes.find(n => n.slug === selected);
    if (!note) return shell("Poggle", emptyState("Note unavailable", primaryLink("Build context", base)), { ...options, status: 404 });
    const sources = note.sources.map(s => {
      const href = /^https:\/\/chatgpt\.com\/space\/page_[a-z0-9]+$/.test(s.url) ? s.url : undefined;
      return row({ title: s.title, ...(href ? { href } : {}), metaHtml: [s.revision === 0 ? "Original Space entry" : "Space revision " + esc(String(s.revision))] });
    }).join("");
    return shell("Poggle", view({
      title: note.title, answer: note.summary, stack: true, back: { label: "Build context", href: path },
      bodyHtml: panel({ id: "next", label: "Next check", bodyHtml: rows(row({ title: note.next })) }) +
        panel({ id: "sources", label: "Sources", note: "Snapshot · " + date, bodyHtml: rows(sources) }),
    }), options);
  }
  const filtered = groups.filter(g => !area || g.name === area);
  const count = filtered.reduce((n, g) => n + g.items.length, 0);
  const form = `<form method="get" action="/dashboard/products/poggle" class="ui-form-row" role="search">
    <input type="hidden" name="view" value="context">
    <input type="hidden" name="org" value="${esc(org)}">
    ${area ? `<input type="hidden" name="area" value="${area}">` : ""}
    ${input({id:"term",label:"Find a build",
      attrs:`type="search" name="q" maxlength="100" placeholder="Search notes and sources" value="${esc(query)}"`})}
    ${button("Search")}${query ? `<a class="ui-btn" href="${esc(path)}">Clear</a>` : ""}</form>`;
  const filters = query ? "" : segmented([{ label:"All", href:base, current:!area },
    ...groups.map(g => ({label:g.name, href:base + "&area=" + g.name, current:g.name === area}))], "Build category");
  const listings = filtered.filter(g => g.items.length).map(g => panel({
    id:g.name.toLowerCase(), label:g.name, note:String(g.items.length),
    bodyHtml:rows(g.items.map(n => row({title:n.title, metaHtml:[esc(n.summary)], href:path + "&note=" + encodeURIComponent(n.slug)})).join("")),
  })).join("");
  return shell("Poggle", view({
    title:"Build context", answer:`Private snapshot · ${date} · ${count} ${count === 1 ? "note" : "notes"}`,
    back:{label:"Poggle",href:product}, stack:true, wide:true,
    actionHtml:primaryLink("Download box",product + "&view=export"),
    bodyHtml:`<div class="ui-card rounded-surface">${form}</div>` + filters +
      (listings || emptyState("No matching build notes",primaryLink("Show all notes",base))),
  }), options);
}

export function downloadBox(archive: string): Response {
  const bytes = Uint8Array.from(atob(archive), c => c.charCodeAt(0));
  return new Response(bytes, { headers: {
    "content-type":"application/zip",
    "content-disposition":'attachment; filename="AdmetosPoggle.zip"',
    "cache-control":"private, no-store",
    "x-content-type-options":"nosniff",
  }});
}
