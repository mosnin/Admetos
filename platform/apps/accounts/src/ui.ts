import { esc } from "./pages.js";

/**
 * The console's shared HTML primitives (docs/design/STANDARD.md): strings, no
 * React, no script, so every page works with JavaScript off. Their classes
 * live in `/assets/console.css`; nothing here sets a colour, a size or a
 * corner. Arguments are plain text unless the name says `html`: text is
 * escaped here, html is trusted markup another primitive (or a page) built.
 *
 * Adapted from yoji (Apache-2.0): the page structure (one view header, one
 * inset card, grouped lists with sticky group headers, quiet rows); see
 * THIRD_PARTY_NOTICES.md.
 *
 * Primitives, for the other console pages to reuse:
 * - `view`: the page: a 52px view header (crumb, title, the answer line, one
 *   primary action) over one inset card.
 * - `group`: a collapsible group with a sticky header and a count (`<details>`).
 * - `row`: one record: a title, a meta line, a right-aligned value, actions.
 * - `stateWord`: a state as a word, toned (never a dot or colour alone).
 * - `meter`: a ticked fill bar with an optional target mark.
 * - `kpis`: the KPI strip: value, label, a delta or note, an optional meter.
 * - `timeline`: steps in order, each with a time and a state word.
 * - `facts`: a definition list of label and value pairs.
 * - `bars`: a stacked share bar with a legend (spend by app, answer times).
 * - `consentRow`: one scope or access row with what it lets the app do.
 * - `segmented`: links that pick one of a few views (periods, filters).
 * - `emptyState`, `notice`-style `callout`: one line and at most one action.
 */

export type Tone = "neutral" | "good" | "warn" | "bad" | "accent";

/** A page: the view header over one inset card. `bodyHtml` is the card's content. */
export function view(o: {
  title: string;
  /** The answer line: what the page says before you read it ("3 waiting, oldest 2 hours"). */
  answer?: string;
  /** The way back, before the title. */
  back?: { href: string; label: string };
  /** One primary action, top right (html). */
  actionHtml?: string;
  /** Under the header, outside the card: a period picker or filters (html). */
  toolsHtml?: string;
  bodyHtml: string;
  /** Wide pages (the approvals queue) use the full console width. */
  wide?: boolean;
  /** Extra data attributes for the view (html-safe name=value pairs). */
  attrs?: string;
  /** The body is a stack of panels (each its own card) rather than one card. */
  stack?: boolean;
}): string {
  const back = o.back ? `<a class="ui-crumb" href="${esc(o.back.href)}">${esc(o.back.label)}</a>` : "";
  return `<div class="ui-view"${o.wide ? " data-wide" : ""}${o.attrs ? ` ${o.attrs}` : ""}>
<header class="ui-vh"><div class="ui-vh-text">${back}<h1 class="ui-vt">${esc(o.title)}</h1>${o.answer ? `<p class="ui-vs">${esc(o.answer)}</p>` : ""}</div>${o.actionHtml ? `<div class="ui-vh-act">${o.actionHtml}</div>` : ""}</header>
${o.toolsHtml ? `<div class="ui-tools">${o.toolsHtml}</div>` : ""}
${o.stack ? `<div class="ui-stack">${o.bodyHtml}</div>` : `<div class="ui-card rounded-surface">${o.bodyHtml}</div>`}
</div>`;
}

/** A place's own navigation: its pages as tabs, the current one marked. Scrolls sideways on a phone. */
export function tabs(items: readonly { label: string; href: string; current?: boolean }[], label: string): string {
  return `<nav class="ui-tabs" aria-label="${esc(label)}">${items
    .map((i) => `<a class="ui-tab" href="${esc(i.href)}"${i.current ? ' aria-current="page"' : ""}>${esc(i.label)}</a>`)
    .join("")}</nav>`;
}

/**
 * A titled card in a stack: the label above, the content inside, and an
 * optional footer band for the form that adds to it. `bare` leaves the
 * content without the card when it brings its own (a table).
 */
export function panel(o: { id: string; label: string; note?: string; bodyHtml: string; footHtml?: string; bare?: boolean }): string {
  const id = esc(o.id);
  const head = `<h2 class="ui-panel-h" id="${id}-h">${esc(o.label)}${o.note ? ` <span class="ui-count">${esc(o.note)}</span>` : ""}</h2>`;
  const foot = o.footHtml ? `<div class="ui-foot">${o.footHtml}</div>` : "";
  return `<section class="ui-panel" id="${id}" aria-labelledby="${id}-h">${head}${o.bare ? `${o.bodyHtml}${foot}` : `<div class="ui-card rounded-surface">${o.bodyHtml}${foot}</div>`}</section>`;
}

/** A text field: its label, then the input. `attrs` carries name, type, required and the rest (html-safe). */
export function input(o: { id: string; label: string; attrs: string; hideLabel?: boolean }): string {
  return `<span class="ui-field"><label class="ui-label${o.hideLabel ? " ac-sr" : ""}" for="${esc(o.id)}">${esc(o.label)}</label><input class="ui-input rounded-control" id="${esc(o.id)}" ${o.attrs}></span>`;
}

/** A select, drawn like the console's fields; the native control keeps its keyboard and its phone picker. */
export function select(o: { attrs: string; optionsHtml: string; id?: string; label?: string; hideLabel?: boolean }): string {
  const label = o.label && o.id ? `<label class="ui-label${o.hideLabel ? " ac-sr" : ""}" for="${esc(o.id)}">${esc(o.label)}</label>` : "";
  const control = `<span class="ui-select-wrap"><select class="ui-select rounded-control"${o.id ? ` id="${esc(o.id)}"` : ""} ${o.attrs}>${o.optionsHtml}</select></span>`;
  return label ? `<span class="ui-field">${label}${control}</span>` : control;
}

/** A form laid out as one row: fields grow, the button stays its size and wraps under on a phone. */
export function formRow(o: { action: string; hiddenHtml?: string; fieldsHtml: string; buttonHtml: string; label?: string }): string {
  return `<form class="ui-form-row" method="post" action="${esc(o.action)}"${o.label ? ` aria-label="${esc(o.label)}"` : ""}>${o.hiddenHtml ?? ""}${o.fieldsHtml}${o.buttonHtml}</form>`;
}

/** A form button in the console's shape. `attrs` adds aria-label, data-primary or data-destructive (html-safe). */
export function button(label: string, attrs = ""): string {
  return `<button type="submit" class="ui-btn rounded-control"${attrs ? ` ${attrs}` : ""}>${esc(label)}</button>`;
}

/** A section of the card: a label over its content, no box of its own. */
export function section(label: string, bodyHtml: string, o: { id?: string; note?: string } = {}): string {
  const id = o.id ? esc(o.id) : "";
  return `<section class="ui-sec"${id ? ` id="${id}" aria-labelledby="${id}-h"` : ""}><h2 class="ui-sec-h"${id ? ` id="${id}-h"` : ""}>${esc(label)}${o.note ? ` <span class="ui-count">${esc(o.note)}</span>` : ""}</h2>${bodyHtml}</section>`;
}

/** A group of rows: collapsible without script, its header sticky while its rows scroll by. */
export function group(o: { label: string; count?: number | string; open?: boolean; rowsHtml: string; tone?: Tone }): string {
  const count = o.count === undefined ? "" : `<span class="ui-count">${esc(String(o.count))}</span>`;
  return `<details class="ui-grp"${o.open === false ? "" : " open"}><summary class="ui-gh"${o.tone && o.tone !== "neutral" ? ` data-tone="${o.tone}"` : ""}><span class="ui-chev" aria-hidden="true"></span><span>${esc(o.label)}</span>${count}</summary><ul class="ui-rows" role="list">${o.rowsHtml}</ul></details>`;
}

/** Rows outside a group: one list in the card. */
export function rows(rowsHtml: string, label?: string): string {
  return `<ul class="ui-rows" role="list"${label ? ` aria-label="${esc(label)}"` : ""}>${rowsHtml}</ul>`;
}

/**
 * One record. `href` makes the title the row's link (the whole row is the
 * target); `selected` marks the one open beside the list.
 */
export function row(o: {
  title: string;
  /** Raw markup for the title, when it needs more than text (a code, a link of its own). */
  titleHtml?: string;
  href?: string;
  /** The second line, as parts joined with a middle dot (html: already escaped). */
  metaHtml?: readonly string[];
  /** Right-aligned: a figure, a state word (html). */
  valueHtml?: string;
  /** Actions, after the value (html: forms or links). */
  actionsHtml?: string;
  selected?: boolean;
  tone?: Tone;
  attrs?: string;
}): string {
  const title = o.titleHtml ?? esc(o.title);
  const main = o.href ? `<a class="ui-row-link" href="${esc(o.href)}"${o.selected ? ' aria-current="true"' : ""}>${title}</a>` : `<span class="ui-row-title">${title}</span>`;
  const meta = o.metaHtml?.filter(Boolean).length ? `<span class="ui-row-meta">${o.metaHtml.filter(Boolean).join(" · ")}</span>` : "";
  return `<li class="ui-row"${o.selected ? " data-selected" : ""}${o.tone && o.tone !== "neutral" ? ` data-tone="${o.tone}"` : ""}${o.attrs ? ` ${o.attrs}` : ""}><span class="ui-row-main">${main}${meta}</span>${o.valueHtml ? `<span class="ui-row-val">${o.valueHtml}</span>` : ""}${o.actionsHtml ? `<span class="ui-row-act">${o.actionsHtml}</span>` : ""}</li>`;
}

/** A state, said as a word and toned. Never a dot. */
export function stateWord(text: string, tone: Tone = "neutral"): string {
  return `<span class="ui-state" data-tone="${tone}">${esc(text)}</span>`;
}

/** A figure: tabular digits on one line, with an optional quieter note. */
export function figure(text: string, note?: string): string {
  return `<span class="ui-fig">${esc(text)}${note ? ` <small>${esc(note)}</small>` : ""}</span>`;
}

/**
 * A ticked fill bar: `value` of `max`, with an optional `target` mark.
 * Purely visual: the numbers it draws are said in `label` for everyone.
 */
export function meter(o: { value: number; max: number; target?: number; label: string; tone?: Tone }): string {
  const pct = (n: number) => (o.max > 0 ? Math.max(0, Math.min(100, Math.round((n / o.max) * 1000) / 10)) : 0);
  const tone = o.tone ?? (o.max > 0 && o.value >= o.max ? "bad" : o.max > 0 && o.value / o.max >= 0.8 ? "warn" : "accent");
  // The CSP allows no style attribute, so widths travel as whole percents the stylesheet maps (console.css).
  return `<span class="ui-meter" role="img" aria-label="${esc(o.label)}" data-tone="${tone}" data-pct="${Math.round(pct(o.value))}"${o.target !== undefined ? ` data-target="${Math.round(pct(o.target))}"` : ""}><span class="ui-meter-fill"></span>${o.target !== undefined ? `<span class="ui-meter-target"></span>` : ""}</span>`;
}

/** The KPI strip: a few figures that answer the page before its rows do. */
export function kpis(items: readonly { label: string; value: string; note?: string; tone?: Tone; meterHtml?: string; href?: string }[]): string {
  return `<dl class="ui-kpis">${items
    .map((k) => {
      const value = k.href ? `<a href="${esc(k.href)}">${esc(k.value)}</a>` : esc(k.value);
      return `<div class="ui-kpi"${k.tone && k.tone !== "neutral" ? ` data-tone="${k.tone}"` : ""}><dt>${esc(k.label)}</dt><dd><span class="ui-kpi-v">${value}</span>${k.note ? `<small>${esc(k.note)}</small>` : ""}${k.meterHtml ?? ""}</dd></div>`;
    })
    .join("")}</dl>`;
}

/** Label and value pairs. Values are html. */
export function facts(items: readonly { label: string; valueHtml: string }[], label?: string): string {
  return `<dl class="ui-facts"${label ? ` aria-label="${esc(label)}"` : ""}>${items.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${f.valueHtml}</dd></div>`).join("")}</dl>`;
}

/** Steps in the order they happened. Each says when and how it ended. */
export function timeline(items: readonly { title: string; timeHtml?: string; stateHtml?: string; detailHtml?: string; tone?: Tone }[], label: string): string {
  return `<ol class="ui-tl" aria-label="${esc(label)}">${items
    .map(
      (s) =>
        `<li class="ui-tl-step"${s.tone && s.tone !== "neutral" ? ` data-tone="${s.tone}"` : ""}><span class="ui-tl-mark" aria-hidden="true"></span><span class="ui-tl-body"><span class="ui-tl-head"><span class="ui-tl-title">${esc(s.title)}</span>${s.stateHtml ?? ""}${s.timeHtml ? `<span class="ui-tl-time">${s.timeHtml}</span>` : ""}</span>${s.detailHtml ? `<span class="ui-tl-detail">${s.detailHtml}</span>` : ""}</span></li>`,
    )
    .join("")}</ol>`;
}

/**
 * Shares of one whole as one stacked bar and a legend. Each part names its
 * count, so nothing is read from the colours. Up to six parts get their own
 * shade; more is a sign the parts should be grouped first.
 */
export function bars(parts: readonly { label: string; value: number; display?: string }[], label: string): string {
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  if (total <= 0) return "";
  const pct = (v: number) => Math.round((Math.max(0, v) / total) * 100);
  return `<div class="ui-bars"><span class="ui-bar" role="img" aria-label="${esc(label)}">${parts
    .filter((p) => p.value > 0)
    .map((p, i) => `<span class="ui-bar-part" data-i="${i % 6}" data-pct="${pct(p.value)}"></span>`)
    .join("")}</span><ul class="ui-legend" role="list">${parts
    .filter((p) => p.value > 0)
    .map((p, i) => `<li data-i="${i % 6}"><span class="ui-key rounded-control" aria-hidden="true"></span><span>${esc(p.label)}</span><span class="ui-fig">${esc(p.display ?? String(p.value))}</span><small>${pct(p.value)}%</small></li>`)
    .join("")}</ul></div>`;
}

/**
 * One thing an app or a person is asked to allow: what it is, what it lets
 * them do, and whether it touches money or acts for someone.
 */
export function consentRow(o: { title: string; detail?: string; weight?: "money" | "acts" | "admin"; controlHtml?: string }): string {
  const weight = o.weight ? ` ${stateWord(o.weight === "money" ? "Money" : o.weight === "acts" ? "Acts for you" : "Admin", "warn")}` : "";
  return `<li class="ui-consent"${o.controlHtml ? " data-control" : ""}>${o.controlHtml ?? ""}<span class="ui-row-main"><span class="ui-row-title">${esc(o.title)}${weight}</span>${o.detail ? `<span class="ui-row-meta">${esc(o.detail)}</span>` : ""}</span></li>`;
}

/** A small set of links where one is current: periods, filters, views. */
export function segmented(items: readonly { label: string; href: string; current?: boolean; count?: number }[], label: string): string {
  return `<nav class="ui-seg rounded-control" aria-label="${esc(label)}">${items
    .map((i) =>
      i.current
        ? `<span class="rounded-control" aria-current="page">${esc(i.label)}${i.count !== undefined ? ` <span class="ui-count">${i.count}</span>` : ""}</span>`
        : `<a class="rounded-control" href="${esc(i.href)}">${esc(i.label)}${i.count !== undefined ? ` <span class="ui-count">${i.count}</span>` : ""}</a>`,
    )
    .join("")}</nav>`;
}

/** An empty surface: one line, and at most one action. */
export function emptyState(line: string, actionHtml = ""): string {
  return `<div class="ui-empty"><p>${esc(line)}</p>${actionHtml}</div>`;
}

/** Something the person should know before the rows: one sentence, toned, at most one action. */
export function callout(textHtml: string, tone: Tone = "neutral", actionHtml = ""): string {
  return `<div class="ui-callout rounded-control" data-tone="${tone}"${tone === "bad" ? ' role="alert"' : ""}><p>${textHtml}</p>${actionHtml}</div>`;
}

/** A link styled as the page's primary action. */
export function primaryLink(label: string, href: string): string {
  return `<a class="ui-btn rounded-control" data-primary href="${esc(href)}">${esc(label)}</a>`;
}

/** How long ago, or how long until, in words a person reads at a glance. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(Math.abs(ms) / 1000));
  if (s < 60) return "under a minute";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

/** A time as `<time>`, shown in UTC, short. */
export function at(iso: string | number | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const text = d.toISOString().slice(0, 16).replace("T", " ");
  return `<time datetime="${d.toISOString()}">${text}</time>`;
}
