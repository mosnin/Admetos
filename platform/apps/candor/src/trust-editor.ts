import { FONT_FAMILIES, defaultTheme, type Theme } from "./core/theme.js";
import { esc } from "./http.js";
import { csrfField } from "./shell.js";
import type { TrustPageContent } from "./trustpage.js";

const colors = [
  ["primary", "Links and actions"], ["accent", "Accent"], ["background", "Background"],
  ["surface", "Panels"], ["text", "Body text"], ["muted", "Secondary text"],
] as const;

const choose = (label: string, name: string, values: readonly string[], current: string) =>
  `<label>${label}<select name="${name}">${values.map(value =>
    `<option value="${value}"${current === value ? " selected" : ""}>${value[0]!.toUpperCase() + value.slice(1)}</option>`
  ).join("")}</select></label>`;

function appearance(theme: Theme) {
  return `<details class="palette">
    <summary>Appearance <small>${esc(theme.name)}</small></summary>
    <input type="hidden" name="styleName" value="${esc(theme.name)}">
    <input type="hidden" name="logoDriveUrn" value="${esc(theme.logoDriveUrn ?? "")}">
    <div class="swatches">${colors.map(([key,label]) =>
      `<label><input type="color" name="color-${key}" value="${esc(theme.colors[key])}"> ${label}</label>`
    ).join("")}</div>
    <div class="pair">
      ${choose("Font", "font", FONT_FAMILIES, theme.font)}
      ${choose("Layout", "layout", ["centered", "split", "sidebar"], theme.layout)}
      ${choose("Density", "density", ["compact", "comfortable", "spacious"], theme.density)}
      <label>Corner radius in pixels<input name="radius" type="number" min="0" max="32" required value="${theme.radius}"></label>
    </div>
  </details>`;
}

type FileChoice = { id: string; title: string; tier: string };

function documentList(files: FileChoice[], selected: string[], more: boolean) {
  const ids = new Set(selected);
  const row = (id: string, title: string, tier: string) => `<li><label>
    <input type="checkbox" name="evidence" value="${esc(id)}"${ids.has(id) ? " checked" : ""}>
    <span>${esc(title)}<small>${esc(tier)}</small></span>
  </label></li>`;
  // Keep earlier selections even if the evidence service returned a different page.
  const unseen = selected.filter(id => !files.some(f => f.id === id));
  const choices = files.map(f => row(f.id, f.title, f.tier === "public" ? "Public document" :
    f.tier === "approval" ? "Requires an NDA and approval" : "Requires an NDA"))
    .concat(unseen.map(id => row(id, id, "Previously listed · Check availability in Evidence")));
  return `<fieldset class="listing"><legend>Documents</legend>
    <p class="muted">Titles are visible on the public page. Each file keeps its own access rules.</p>
    ${choices.length ? `<ul>${choices.join("")}</ul>` : '<p>No documents to list yet.</p>'}
    ${more ? `<details><summary>Include earlier files</summary>
      <label>Additional evidence IDs, one per line<textarea name="extraEvidence" rows="3"></textarea></label>
    </details>` : ""}
    <p><a href="/app/evidence" target="_blank" rel="noopener noreferrer">Open evidence →</a></p>
  </fieldset>`;
}

export function trustEditor(csrf: string, version: number, initial: TrustPageContent | null, files: FileChoice[], more: boolean) {
  const theme = initial?.theme ?? defaultTheme();
  const sections = initial?.sections ?? [];
  const fields = Array.from({ length: 30 }, (_, i) => {
    const item = sections[i];
    return `<div class="content-section"${item ? "" : " data-new"}>
      <input type="hidden" name="id${i}" value="${esc(item?.id ?? "")}">
      <label>Section ${i + 1}<input type="text" maxlength="140" placeholder="Section heading" name="title${i}" value="${esc(item?.title ?? "")}"></label>
      <label>Text<textarea rows="4" placeholder="Describe your practices" name="body${i}" maxlength="4000">${esc(item?.body ?? "")}</textarea></label>
      ${item ? `<label><input type="checkbox" name="remove${i}" value="yes">Remove this section</label>` : ""}
    </div>`;
  }).join("");
  return `<section id="proposal">
    <div class="section-heading"><h2>Propose a change</h2><span class="pill">Based on version ${version}</span></div>
    <form method="post" action="/app/trust-page/changesets" class="editor">
      ${csrfField(csrf)}<input type="hidden" name="baseVersion" value="${version}"><input type="hidden" name="editor" value="page">
      <div class="composition">
        <div>
          <label>Company<input name="company" type="text" maxlength="120" required value="${esc(initial?.company ?? "")}" autocomplete="organization"></label>
          <label>Page heading<input name="headline" type="text" maxlength="140" value="${esc(theme.copy.headline)}"></label>
          <label>Introduction<textarea name="subheadline" maxlength="400" rows="3">${esc(theme.copy.subheadline)}</textarea></label>
          <fieldset class="sections"><legend>Sections</legend>
            <p class="muted">Add up to 30 sections. A new field appears as you write.</p>${fields}
          </fieldset>
          <label>Footer<textarea name="footer" rows="3" maxlength="400">${esc(theme.copy.footer)}</textarea></label>
        </div>
        <div>${appearance(theme)}${documentList(files, initial?.evidence ?? [], more)}</div>
      </div>
      <div class="actions"><button type="submit">Propose and preview</button>
        <small>An owner or admin must publish a proposal before reviewers see it.</small>
      </div>
    </form>
  </section>`;
}

/** Encode only visible editor choices. The existing proposal service still
 * validates the complete document, version, theme and org-bound evidence. */
export function editorContent(data: Record<string, unknown>) {
  const text = (name: string): string => typeof data[name] === "string" ? data[name] : "";
  const used = new Set(Array.from({ length: 30 }, (_,i) => text("id" + i)));
  let next = 1;
  const sections = Array.from({ length: 30 }, (_, i) => {
    if (text("remove" + i) === "yes") return [];
    const title = text("title" + i);
    const body = text("body" + i).replaceAll("\r\n", "\n");
    if (!text("id" + i) && !title && !body) return [];
    while (used.has("section-" + next)) next++;
    return [{ id: text("id" + i) || "section-" + next++, title, body }];
  }).flat();
  const evidence = data.evidence === undefined ? [] : Array.isArray(data.evidence) ? data.evidence : [data.evidence];
  return {
    company: text("company"), sections, evidence: evidence.concat(text("extraEvidence").split(/\s+/).filter(Boolean)),
    theme: {
      name: text("styleName"), font: text("font"), layout: text("layout"), density: text("density"),
      radius: text("radius") ? Number(text("radius")) : Number.NaN, logoDriveUrn: text("logoDriveUrn") || null,
      colors: Object.fromEntries(colors.map(([key]) => [key, text("color-" + key)])),
      copy: { headline: text("headline"), subheadline: text("subheadline").replaceAll("\r\n", "\n"), footer: text("footer").replaceAll("\r\n", "\n") },
    },
  };
}
