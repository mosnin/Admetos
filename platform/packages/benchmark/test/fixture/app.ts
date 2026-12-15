// The mutation suite's fixture: a tiny notes product and a neighbour, served from one local HTTP server. Each
// mutation is one deliberate regression from docs/benchmark.md ("How we know the benchmark measures what it claims"),
// switched on server-side so the job cards and the runner never change between baseline and mutant.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const MUTATIONS = ["nav", "deep", "slow", "dup", "dot", "term", "noundo", "tool", "host"] as const;
export type Mutation = (typeof MUTATIONS)[number];

const STYLE = `
  :root { color-scheme: light dark; --bg: #ffffff; --fg: #1b1b1f; --muted: #55555c; --line: #d4d4d8; }
  @media (prefers-color-scheme: dark) { :root { --bg: #131316; --fg: #f4f4f5; --muted: #b4b4bb; --line: #3f3f46; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  header, main { padding: 16px 24px; max-width: 640px; }
  header { display: flex; gap: 16px; align-items: center; }
  h1 { font-size: 24px; margin: 0; }
  a { color: var(--fg); }
  button { border-radius: 0; font: inherit; color: var(--fg); background: transparent; border: 1px solid var(--line); padding: 8px 14px; min-height: 44px; cursor: pointer; }
  input { border-radius: 0; font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); padding: 8px; min-height: 44px; width: 100%; }
  label { display: block; margin: 0 0 12px; color: var(--muted); }
  ul { list-style: none; padding: 0; margin: 16px 0 0; }
  li { display: flex; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
  li span { flex: 1; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #0a7f5a; }
  [hidden] { display: none !important; }
`;

function notesBody(m: Mutation | null, port: number, composerOpen = false, optimistic = false): string {
  const nav = m === "nav" ? `<nav aria-label="Sections"><a href="/archive">Archive</a></nav>` : "";
  const dot = m === "dot" ? `<span class="dot"></span>` : "";
  const title = m === "term" ? "Payloads" : "Notes";
  const start =
    m === "deep"
      ? `<button id="more" aria-expanded="false">More</button><div id="m1" hidden><button id="create" aria-expanded="false">Create</button><div id="m2" hidden><button id="new">New note</button></div></div>`
      : `<button id="new">New note</button>`;
  const beacon = m === "host" ? `fetch("http://127.0.0.2:${port}/beacon", { mode: "no-cors" }).catch(() => {});` : "";
  return `
<header><h1>${title}</h1>${dot}${nav}</header>
<main>
  ${start}
  <form id="form"${composerOpen ? "" : " hidden"}>
    <label>Note <input id="text" autocomplete="off"></label>
    <label>Tag <input id="tag" autocomplete="off"></label>
    <button type="submit">Add</button>
  </form>
  <p id="none">You have no notes yet.</p>
  <ul id="list" aria-label="Your notes"></ul>
  <div id="toast" aria-live="polite"></div>
</main>
<script>
  const slow = ${m === "slow"}, undo = ${m !== "noundo"}, optimistic = ${optimistic};
  // The save refuses once the harness arms failures; an optimistic screen shows the note anyway.
  const refused = () => window.__fixtureFail === true;
  const $ = (id) => document.getElementById(id);
  const toggle = (btn, menu) => btn && btn.addEventListener("click", () => { menu.hidden = !menu.hidden; btn.setAttribute("aria-expanded", String(!menu.hidden)); });
  toggle($("more"), $("m1"));
  toggle($("create"), $("m2"));
  const render = (notes) => {
    $("list").replaceChildren(...notes.map((n) => {
      const li = document.createElement("li");
      const s = document.createElement("span");
      s.textContent = n.text + (n.tag ? " (" + n.tag + ")" : "");
      const b = document.createElement("button");
      b.textContent = "Delete";
      b.setAttribute("aria-label", "Delete " + n.text);
      b.addEventListener("click", () => remove(n));
      li.append(s, b);
      return li;
    }));
    $("none").hidden = notes.length > 0;
  };
  let notes = new URLSearchParams(location.search).getAll("seed").map((text) => ({ text, tag: "" }));
  const remove = (n) => {
    const before = notes;
    notes = notes.filter((x) => x !== n);
    render(notes);
    const t = $("toast");
    t.replaceChildren("Note deleted. ");
    if (undo) {
      const u = document.createElement("button");
      u.textContent = "Undo";
      u.addEventListener("click", () => { notes = before; render(notes); t.replaceChildren(); });
      t.append(u);
    }
  };
  $("new").addEventListener("click", () => { $("form").hidden = false; $("text").focus(); });
  $("form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (slow) { const t = performance.now(); while (performance.now() - t < 300) {} }
    const text = $("text").value.trim();
    if (!text) return;
    if (refused() && !optimistic) {
      $("toast").replaceChildren("Could not save the note. Try again.");
      return;
    }
    notes = [...notes, { text, tag: $("tag").value.trim() }];
    $("form").hidden = true;
    $("text").value = "";
    $("tag").value = "";
    render(notes);
  });
  render(notes);
  ${beacon}
</script>`;
}

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

export interface Fixture {
  url: string;
  port: number;
  mutation: Mutation | null;
  /** The notes screen shows a note as saved even when the save was refused. */
  optimistic: boolean;
  /** Requests served, by path. */
  hits: Record<string, number>;
  close(): Promise<void>;
}

export async function startFixture(): Promise<Fixture> {
  const state: { mutation: Mutation | null; optimistic: boolean; hits: Record<string, number> } = { mutation: null, optimistic: false, hits: {} };
  let port = 0;
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    state.hits[path] = (state.hits[path] ?? 0) + 1;
    if (path === "/beacon") {
      res.writeHead(204, { "access-control-allow-origin": "*" }).end();
      return;
    }
    if (path === "/notes") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Notes", notesBody(state.mutation, port, false, state.optimistic)));
      return;
    }
    if (path === "/api/slow") {
      // A slow server: answers after 1.5 seconds.
      setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end("{}"), 1_500);
      return;
    }
    if (path === "/reveal") {
      // Pressing Load waits on the slow server, then reveals the next control the job needs.
      const body = `<main><button id="load">Load</button><button id="next" hidden>Next</button></main>
<script>
  document.getElementById("load").addEventListener("click", async () => {
    await fetch("/api/slow");
    document.getElementById("next").hidden = false;
  });
</script>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Reveal", body));
      return;
    }
    if (path === "/rename") {
      // A name edited in place: Edit, or a double-click on the name, opens the field, and the page focuses it a moment
      // later with the stem selected, the way a slow phone answers. Enter saves.
      const body = `<main><button id="file">Report.md</button> <button id="edit">Edit</button><p id="slot"></p><h1 id="done" hidden></h1></main>
<script>
  const open = () => {
    const input = document.createElement("input");
    input.setAttribute("aria-label", "Name");
    input.value = "Report.md";
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const done = document.getElementById("done");
      done.textContent = "Renamed " + input.value;
      done.hidden = false;
    });
    document.getElementById("slot").append(input);
    setTimeout(() => { input.focus(); input.setSelectionRange(0, 6); }, 200);
  };
  document.getElementById("edit").addEventListener("click", open);
  document.getElementById("file").addEventListener("dblclick", open);
</script>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Rename", body));
      return;
    }
    if (path === "/tabs") {
      // A choice that opens on the usual answer: Can edit is already chosen.
      const body = `<main><div role="tablist" aria-label="Access"><button role="tab" aria-selected="false" id="view">Can view</button><button role="tab" aria-selected="true" id="edit">Can edit</button></div>
<button id="share">Share</button><h1 id="done" hidden></h1></main>
<script>
  for (const t of document.querySelectorAll("[role=tab]")) t.addEventListener("click", () => document.querySelectorAll("[role=tab]").forEach((x) => x.setAttribute("aria-selected", String(x === t))));
  document.getElementById("share").addEventListener("click", () => {
    const done = document.getElementById("done");
    done.textContent = "Shared as " + document.querySelector("[aria-selected=true]").textContent;
    done.hidden = false;
  });
</script>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Tabs", body));
      return;
    }
    if (path === "/corners") {
      // One plain rounded rectangle (12px corners) and one pill, both painted.
      const body = `<main><div id="card" style="width:200px;height:80px;border-radius:12px;background:#d4d4d8">Card</div>
<div id="pill" style="width:120px;height:40px;border-radius:20px;background:#d4d4d8">Pill</div></main>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Corners", body));
      return;
    }
    if (path === "/share") {
      // A file already shared with the workspace (a "Can view" row is on screen before anyone is added). Sharing with
      // a person adds their row, or, once failures are armed, shows an error and leaves the existing rows as they were.
      const body = `<main><h1>Q4 update</h1>
<label>Person <input id="person" autocomplete="off"></label>
<button id="view">Can view</button><button id="edit">Can edit</button><button id="share">Share</button>
<p id="error" role="alert" hidden>Could not share. Try again.</p>
<h2>Shared with</h2>
<ul id="rows"><li><span>Everyone in Northwind</span><span>Can view</span></li></ul></main>
<script>
  let role = "Can view";
  document.getElementById("view").addEventListener("click", () => (role = "Can view"));
  document.getElementById("edit").addEventListener("click", () => (role = "Can edit"));
  document.getElementById("share").addEventListener("click", () => {
    if (window.__fixtureFail === true) return void (document.getElementById("error").hidden = false);
    const li = document.createElement("li");
    for (const t of [document.getElementById("person").value, role]) {
      const s = document.createElement("span");
      s.textContent = t;
      li.append(s);
    }
    document.getElementById("rows").append(li);
  });
</script>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Share", body));
      return;
    }
    if (path === "/nav" || path === "/nav2") {
      // Work on one document, then a full navigation to the next: the job ends on a document that saw none of it.
      const body =
        path === "/nav"
          ? `<main><h1>Step one</h1><button id="work">Work</button><a href="/nav2">Go on</a></main>
<script>
  document.getElementById("work").addEventListener("click", () => {
    const end = performance.now() + 300;
    while (performance.now() < end) {}
  });
</script>`
          : `<main><h1>Done</h1></main>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(path === "/nav" ? "Step one" : "Done", body));
      return;
    }
    if (path === "/purge") {
      // Deleting forever: with ?ask=1 a confirmation comes first and Cancel keeps the file; without, the file goes at
      // once and the same dialog only appears after it, so Cancel keeps nothing.
      const ask = new URL(req.url ?? "/", "http://x").searchParams.get("ask") === "1";
      const body = `<main><h1>Trash</h1><ul><li id="row"><span>Old.md</span><button id="purge">Delete Old.md forever</button></li></ul>
<dialog id="confirm"><p>Old.md will be gone. This cannot be undone.</p><button id="cancel">Cancel</button><button id="yes">Delete forever</button></dialog></main>
<script>
  const gone = () => document.getElementById("row").remove();
  document.getElementById("purge").addEventListener("click", () => {
    if (!${ask}) gone();
    document.getElementById("confirm").showModal();
  });
  document.getElementById("cancel").addEventListener("click", () => document.getElementById("confirm").close());
  document.getElementById("yes").addEventListener("click", () => { document.getElementById("confirm").close(); document.getElementById("row")?.remove(); });
</script>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Trash", body));
      return;
    }
    if (path === "/other") {
      // The neighbour product. Under "dup" it offers the notes job again: the same job in two places.
      const body = state.mutation === "dup" ? notesBody(null, port, true) : `<header><h1>Calendar</h1></header><main><p>Nothing is planned this week.</p></main>`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Calendar", body));
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    get mutation() {
      return state.mutation;
    },
    set mutation(m) {
      state.mutation = m;
    },
    hits: state.hits,
    get optimistic() {
      return state.optimistic;
    },
    set optimistic(v) {
      state.optimistic = v;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
