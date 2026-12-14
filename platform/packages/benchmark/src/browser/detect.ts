// source: Heat Ray's product eval backstop (overkill-team, scripts/evals/detectors.mjs), repurposed for the Admetos
// benchmark's Craft dimension. The corner, wrap, generic-label and empty-region checks are ported; the dot, overflow,
// clip and type-scale checks are new. The original carries no licence header; it is first-party code of the same owner.
//
// DETECT runs inside the page, so it is self-contained: no imports, no closures over module state. Each finding is
// { check, msg, box }. These are cheap, deterministic checks that catch plain mistakes; they never say a screen is good.

export interface DetectOptions {
  /** Font sizes (px) the design system allows. Empty: the type check is skipped. */
  typeScale: number[];
}

export interface DetectFinding {
  check: "corner" | "dot" | "wrap" | "generic-label" | "empty-region" | "overflow" | "clip" | "type" | "placeholder-icon";
  msg: string;
  box: { x: number; y: number; w: number; h: number } | null;
}

export const CRAFT_CHECKS: Record<DetectFinding["check"], string> = {
  corner: "a rounded corner that is not a squircle or a pill",
  dot: "a dot (the only acceptable dot shows whether a human is online)",
  wrap: "a label that wraps in a row, cell, button, tab or nav item",
  "generic-label": "a generic heading or tab label",
  "empty-region": "an empty or skeleton-only region after the page settled",
  overflow: "the page scrolls sideways",
  clip: "text clipped by its container without an ellipsis",
  type: "a font size off the type scale",
  "placeholder-icon": "an icon built as a placeholder (no Jiggicons licence key)",
};

export const DETECT = (opts: DetectOptions): DetectFinding[] => {
  const findings: DetectFinding[] = [];
  const add = (check: DetectFinding["check"], msg: string, el: Element | null) => {
    const r = el?.getBoundingClientRect?.();
    findings.push({ check, msg, box: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null });
  };
  const vis = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity > 0.01 && !el.closest("[aria-hidden=true][data-benchmark-ignore]");
  };
  const name = (el: Element) => {
    const t = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `<${el.tagName.toLowerCase()}>${t ? ` "${t}"` : ""}`;
  };
  // Alpha is read only from a colour that has one: the fourth comma value, or what follows the slash. An opaque
  // rgb(r, g, b) is 1, whatever its blue channel.
  const alpha = (c: string) => {
    if (!c || c === "transparent") return 0;
    const m = c.match(/^[a-z]+\(([^)]*)\)$/i);
    if (!m) return 1;
    const body = m[1]!;
    const slash = body.split("/");
    const a = slash.length > 1 ? slash[1]!.trim() : body.split(",").length === 4 ? body.split(",")[3]!.trim() : null;
    if (a === null || a === "") return 1;
    const v = a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
    return Number.isFinite(v) ? v : 1;
  };
  const painted = (cs: CSSStyleDeclaration) =>
    alpha(cs.backgroundColor) > 0.02 || cs.backgroundImage !== "none" || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0 || (cs.boxShadow && cs.boxShadow !== "none");
  const ownText = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || "").trim());
  const all = [...document.querySelectorAll("body *")].filter(vis);
  const art = (el: Element) => !!el.closest("svg, canvas, video, img, picture, [role=img], [role=meter], [role=progressbar]");

  // Corners: a pill or circle (radius >= half the height), or a squircle: the browser's corner-shape superellipse, or
  // an element a squircle engine paints (data-squircle-paint) or marks (data-squircle). Anything else is a plain
  // rounded rectangle.
  const shapes = CSS.supports("corner-shape", "squircle");
  for (const el of all) {
    const cs = getComputedStyle(el);
    const drawn = Math.max(...["top-left", "top-right", "bottom-left", "bottom-right"].map((c) => parseFloat(cs.getPropertyValue(`border-${c}-radius`)) || 0));
    // Under 2px a corner reads as square whatever its shape, and a box under 8px on a side (an icon glyph, a hairline)
    // has no corner a person can see: neither is a squircle miss.
    if (drawn < 2 || !painted(cs)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    if (drawn >= Math.min(r.height, r.width) / 2 - 0.5) continue;
    const shape = (cs.getPropertyValue("corner-shape") || "").trim();
    // Chromium computes a plain round corner as superellipse(1): only an exponent above 1 (or the squircle keyword) is one.
    const k = /superellipse\(\s*([\d.]+)/.exec(shape);
    const squircle = /squircle/.test(shape) || (k !== null && parseFloat(k[1]!) > 1) || el.hasAttribute("data-squircle-paint") || el.hasAttribute("data-squircle");
    if (shapes && !squircle) add("corner", `rounded corner that is not a squircle (radius ${drawn}px, corner-shape ${shape || "round"}): ${name(el)}`, el);
  }

  // Dots: a small round painted mark with no text. Human presence opts out (data-presence, or a label naming it).
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width > 12 || r.height > 12 || r.width < 3 || Math.abs(r.width - r.height) > 1.5) continue;
    if ((el.textContent || "").trim() || el.closest("[data-presence], input, [role=radio], [role=checkbox], [role=switch]") || art(el)) continue;
    const cs = getComputedStyle(el);
    if (!painted(cs)) continue;
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    if (radius < r.width / 2 - 0.5) continue;
    const label = el.getAttribute("aria-label") || el.getAttribute("title") || "";
    if (/online|away|last seen/i.test(label)) continue;
    add("dot", `a ${Math.round(r.width)}px dot: ${name(el.parentElement || el)}`, el);
  }

  // Wrap: one line per text in rows, cells, nav items, buttons, tabs and labels. Body paragraphs are exempt.
  const ROW = "td, th, [role=row], [role=option], [role=gridcell], [role=cell], [role=tab], [role=menuitem], button, label, nav a, aside a";
  for (const el of all) {
    if (!ownText(el) || el.closest("p, blockquote, [data-prose], textarea, [contenteditable=true]")) continue;
    const host = el.closest(ROW);
    if (!host) continue;
    const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2;
    const tops: number[] = [];
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !(node.textContent || "").trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const q of range.getClientRects()) if (q.width > 1 && !tops.some((t) => Math.abs(t - q.top) < lh / 2)) tops.push(q.top);
    }
    if (tops.length > 1) add("wrap", `text wraps to ${tops.length} lines in a ${host.tagName.toLowerCase()}: ${name(el)}`, el);
  }

  // Generic labels in tabs and the page heading.
  const GENERIC = /^(page|untitled( page)?|new page|new tab|tab|loading(…|\.\.\.)?|undefined|null)?$/i;
  for (const el of document.querySelectorAll("[role=tab]")) {
    if (!vis(el)) continue;
    const t = ((el as HTMLElement).innerText || el.getAttribute("aria-label") || "").trim();
    if (GENERIC.test(t)) add("generic-label", `generic tab label "${t || "(empty)"}"`, el);
  }
  for (const el of document.querySelectorAll("h1")) if (vis(el) && GENERIC.test((el as HTMLElement).innerText.trim())) add("generic-label", `generic page heading "${(el as HTMLElement).innerText.trim() || "(empty)"}"`, el);

  // Empty or skeleton-only regions once the page has settled.
  const SKELETON = "[class*=skeleton], [class*=shimmer], .animate-pulse, [aria-busy=true]";
  if (!(document.body.innerText || "").trim()) add("empty-region", "the page rendered nothing", document.body);
  for (const el of all) {
    if (!el.matches("aside, nav, main, section, [role=region], [role=listbox]")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 60) continue;
    const lcs = getComputedStyle(el);
    if (el.closest("[aria-live]") || ((lcs.position === "fixed" || lcs.position === "absolute") && !painted(lcs))) continue;
    const text = ((el as HTMLElement).innerText || "").trim();
    if (!text && !el.querySelector("img, svg, canvas, video, input, textarea, iframe")) add("empty-region", `empty region ${Math.round(r.width)}x${Math.round(r.height)}: ${name(el)}`, el);
    else if (el.querySelector(SKELETON) && ![...el.querySelectorAll("*")].some((n) => ownText(n) && !n.closest(SKELETON))) add("empty-region", `skeleton-only region: ${name(el)}`, el);
  }

  // Overflow: the page itself scrolls sideways.
  const doc = document.scrollingElement || document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) add("overflow", `the page is ${doc.scrollWidth - doc.clientWidth}px wider than the window`, null);

  // Clip: an element with its own text that its box cuts off, without an ellipsis to say so.
  for (const el of all) {
    if (!ownText(el) || el.closest("textarea, [contenteditable=true], pre, code")) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowX !== "hidden" && cs.overflowX !== "clip") continue;
    if (cs.textOverflow === "ellipsis") continue;
    const he = el as HTMLElement;
    // Visually hidden text (a screen-reader label) is clipped on purpose.
    const box = he.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1 || (cs.position === "absolute" && cs.clip !== "auto") || cs.clipPath.startsWith("inset(50%")) continue;
    if (he.scrollWidth > he.clientWidth + 1 && he.clientWidth > 0) add("clip", `text clipped by ${he.scrollWidth - he.clientWidth}px: ${name(el)}`, el);
  }

  // Type: own text at a size off the scale.
  if (opts.typeScale.length) {
    const seen = new Set<string>();
    for (const el of all) {
      if (!ownText(el)) continue;
      const px = Math.round(parseFloat(getComputedStyle(el).fontSize) * 100) / 100;
      if (opts.typeScale.some((s) => Math.abs(s - px) < 0.26)) continue;
      const key = `${px}`;
      if (seen.has(key)) continue;
      seen.add(key);
      add("type", `font size ${px}px is off the type scale: ${name(el)}`, el);
    }
  }
  // Placeholder icons: the stand-in a build without the Jiggicons key draws for a paid icon. Read from the page, not
  // guessed: the generator marks it (data-icon-placeholder), and a build made before the mark is matched by its exact
  // square. A screen drawn with them is not the product's real craft, so Craft is reported as not comparable.
  const stand = [...document.querySelectorAll("svg rect")].filter(
    (r) => r.hasAttribute("data-icon-placeholder") || (r.getAttribute("x") === "4.75" && r.getAttribute("y") === "4.75" && r.getAttribute("width") === "14.5" && r.getAttribute("height") === "14.5" && r.getAttribute("rx") === "3.25" && r.getAttribute("opacity") === "0.35"),
  ).filter((r) => vis(r.closest("svg")!));
  if (stand.length) add("placeholder-icon", `${stand.length} placeholder icon${stand.length === 1 ? "" : "s"}`, null);
  return findings;
};
