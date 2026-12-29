import { parseFragment, type DefaultTreeAdapterTypes as Tree } from "parse5";

// Treat the input as untrusted data, even for a file with an SVG extension.
// Rebuild a limited drawing in the static page worker. Only the resulting
// image is shown, never source markup, inline DOM, style sheets or URLs.
const ns = "http://www.w3.org/2000/svg";
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const shapes = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline", "line", "text"]);
const gradient = new Set(["linearGradient", "radialGradient"]);
const drawing = new Set([...shapes, ...gradient, "stop", "tspan", "g", "defs"]);
const attr = (node: Tree.Element, key: string) => node.attrs.find((a) => a.name === key && !a.prefix)?.value.trim() ?? "";
const identifier = /^[a-zA-Z_][\w.-]{0,79}$/;
const color = /^(?:#[\da-f]{3,8}|[a-z]{1,32}|(?:rgb|hsl)a?\([\d,%. +\/-]{1,80}\))$/i;
const length = /^[-+]?(?:\d{1,8}(?:\.\d{0,14})?|\.\d{1,14})(?:[eE][+-]?\d{1,2})?(?:%|px|em|pt)?$/;
const lengths = new Set(
  "x y x1 y1 x2 y2 dx dy cx cy fx fy r rx ry fr width height offset opacity stroke-width stroke-opacity stroke-miterlimit fill-opacity stop-opacity font-size letter-spacing".split(
    " ",
  ),
);
const options: Record<string, RegExp> = {
  "fill-rule": /^(evenodd|nonzero)$/,
  "stroke-linecap": /^(round|square|butt)$/,
  "stroke-linejoin": /^(bevel|round|miter)$/,
  "text-anchor": /^(start|middle|end)$/,
  "font-family": /^(?:sans-serif|monospace|serif|system-ui)$/,
  "font-style": /^(italic|normal|oblique)$/,
  "font-weight": /^(normal|bold|[1-9]00)$/,
  "dominant-baseline": /^(auto|middle|alphabetic|central|hanging|text-before-edge|text-after-edge)$/,
  "vector-effect": /^(none|non-scaling-stroke)$/,
  visibility: /^(visible|hidden|collapse)$/,
  display: /^(none|inline|block)$/,
  spreadMethod: /^(pad|reflect|repeat)$/,
  gradientUnits: /^(objectBoundingBox|userSpaceOnUse)$/,
};
const ignored = new Set(["id", "version", "xmlns", "viewBox", "preserveAspectRatio", "role", "focusable", "aria-label", "aria-hidden"]);
function unit(v: string) {
  if (!length.test(v)) return;
  const n = parseFloat(v);
  if (Math.abs(n) > 1e6 || (n !== 0 && Math.abs(n) < 1e-8)) return;
  return v;
}
function dimensions(root: Tree.Element) {
  let box = attr(root, "viewBox").split(/[\s,]+/);
  if (box.length !== 4 || box.some((v) => !unit(v) || !Number.isFinite(Number(v)))) {
    if (attr(root, "viewBox")) throw new Error("Invalid drawing bounds");
    const size = (key: string, fallback: number) => {
      const value = unit(attr(root, key));
      if (!value && attr(root, key)) throw new Error("Unsupported dimension");
      return value && !value.endsWith("%") ? parseFloat(value) : fallback;
    };
    box = ["0", "0", String(size("width", 300)), String(size("height", 150))];
  }
  const width = Number(box[2]),
    height = Number(box[3]);
  if (width < 0.001 || height < 0.001 || Math.max(width / height, height / width) > 128) throw new Error("Drawing bounds");
  const scale = Math.min(1, 2048 / Math.max(width, height));
  return { view: box.join(" "), width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export interface Diagram {
  width: number;
  height: number;
  title: string;
  incomplete: boolean;
}
export function staticVector(input: string): { body: string; diagram: Diagram } {
  if (!input || input.length > 1024 * 1024 || /<!ENTITY/i.test(input)) throw new Error("Unsupported drawing");
  const fragment = parseFragment(input.replace(/^\uFEFF/, "").trim());
  const roots = fragment.childNodes.filter((node): node is Tree.Element => "tagName" in node);
  const root = roots[0];
  if (!root || roots.length !== 1 || root.tagName !== "svg" || root.namespaceURI !== ns) throw new Error("Missing drawing");
  const { view, width, height } = dimensions(root);
  let incomplete = false,
    title = "",
    nodes = 0,
    drawable = 0,
    commands = 0,
    points = 0,
    textSize = 0,
    stops = 0;
  let attributeBudget = 2 * 1024 * 1024;
  const gradients = new Map<string, string>();
  const defs = new Map<string, Tree.Element>();
  const classes = new Map<string, string>();
  function scan(node: Tree.Node, depth: number) {
    if (++nodes > 12500 || depth > 48) throw new Error("Drawing complexity");
    if (!("tagName" in node) || node.namespaceURI !== ns) return;
    if (node.attrs.length > 80) throw new Error("Drawing attributes");
    const tag = node.tagName;
    if (tag === "title" && depth === 1)
      title = node.childNodes
        .map((n) => ("value" in n ? n.value : ""))
        .join("")
        .trim()
        .slice(0, 180);
    if (tag === "style") {
      const sheet = node.childNodes
        .map((n) => ("value" in n ? n.value : ""))
        .join("")
        .slice(0, 32000);
      for (const block of sheet.split("}").slice(0, 128)) {
        if (!block.trim()) continue;
        const [selector, values, ...more] = block.split("{");
        const name = selector?.trim().match(/^\.([a-zA-Z_][\w-]{0,63})$/)?.[1];
        if (!more.length && name && values && values.length < 2048) classes.set(name, values);
        else incomplete = true;
      }
      return;
    }
    if (node !== root && !drawing.has(tag) && tag !== "a" && tag !== "symbol") return;
    const id = attr(node, "id");
    if (identifier.test(id)) {
      if (gradient.has(tag)) gradients.set(id, "paint" + gradients.size);
      if (shapes.has(tag) || tag === "symbol" || tag === "g") defs.set(id, node);
    }
    for (const child of node.childNodes) scan(child, depth + 1);
  }
  scan(root, 0);
  function numericList(v: string, path: boolean) {
    if (!v || v.length > 512000 || !(path ? /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]+$/ : /^[0-9eE.,\s+-]+$/).test(v)) return;
    const values = v.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g);
    if (!values || (points += values.length) > 100000) throw new Error("Drawing coordinates");
    if (values.some((s) => s.length > 24 || !unit(s))) return;
    return v;
  }
  function checked(key: string, value: string) {
    if (lengths.has(key)) return unit(value);
    if (key === "transform" || key === "gradientTransform") {
      if (value.length > 1024 || !/^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9eE.,\s+-]+\)[\s,]*){1,12}$/.test(value))
        return;
      if (!numericList(value.replace(/[a-zA-Z]+\s*\(/g, ",").replace(/\)/g, ","), false)) return;
      return value;
    }
    if (key === "fill" || key === "stroke" || key === "color" || key === "stop-color") {
      if (value.length <= 100 && color.test(value)) return value;
      const id = value.match(/^url\(\s*#([a-zA-Z_][\w.-]{0,79})\s*\)$/)?.[1];
      if ((key === "fill" || key === "stroke") && id && gradients.has(id)) return "url(#" + gradients.get(id) + ")";
      return;
    }
    if (key === "d" || key === "points") return numericList(value, key === "d");
    if (Object.hasOwn(options, key) && options[key]!.test(value)) return value;
  }
  function attributes(node: Tree.Element) {
    const values = new Map<string, string>();
    const add = (key: string, value: string) => {
      if (node === root && (key === "width" || key === "height")) return;
      if ((attributeBudget -= key.length + value.length + 4) < 0) throw new Error("Drawing attributes");
      const result = checked(key, value);
      if (result) values.set(key, result);
      else incomplete = true;
    };
    const apply = (list: string) => {
      if (list.length > 4096 || (attributeBudget -= list.length) < 0) throw new Error("Drawing styles");
      for (const part of list.split(";")) {
        if (!part.trim()) continue;
        const [property, value, ...rest] = part.split(":");
        if (!rest.length && property && value) add(property.trim().toLowerCase(), value.trim());
        else incomplete = true;
      }
    };
    for (const a of node.attrs) {
      const key = a.name;
      if (a.prefix || ignored.has(key) || key === "class" || key === "style" || (key === "href" && node.tagName === "use")) continue;
      add(key, a.value.trim());
    }
    const selectors = attr(node, "class").split(/\s+/).filter(Boolean);
    if (selectors.length > 20) throw new Error("Drawing classes");
    for (const name of selectors) {
      const style = classes.get(name);
      if (style) apply(style);
      else incomplete = true;
    }
    apply(attr(node, "style"));
    if (gradient.has(node.tagName)) {
      const id = gradients.get(attr(node, "id"));
      if (id) values.set("id", id);
    }
    return Array.from(values, ([key, value]) => " " + key + '="' + escapeText(value) + '"').join("");
  }
  const draw = (n: Tree.Node, depth: number, ref: boolean, writing: boolean, defsOnly: boolean): string => {
    if (++commands > 20000 || depth > 48) throw new Error("Drawing too complex");
    if (n.nodeName === "#text" && writing) {
      const data = (n as Tree.TextNode).value;
      if ((textSize += data.length) > 65536) throw new Error("Drawing labels");
      return escapeText(data);
    }
    if (!("tagName" in n)) return "";
    const tag = n.tagName;
    if (tag === "title" || tag === "desc" || tag === "style" || tag === "metadata") return "";
    if (n.namespaceURI !== ns) {
      incomplete = true;
      return "";
    }
    if (tag === "symbol" && !ref) return "";
    if (tag === "use") {
      const target = defs.get(n.attrs.find((a) => a.name === "href" && a.value.startsWith("#"))?.value.slice(1) ?? "");
      if (target && !ref) {
        const pos = (key: string) => parseFloat(unit(attr(n, key)) ?? "0");
        return (
          "<g" +
          attributes(n) +
          '><g transform="translate(' +
          pos("x") +
          " " +
          pos("y") +
          ')">' +
          draw(target, depth + 1, true, false, defsOnly) +
          "</g></g>"
        );
      }
      incomplete = true;
      return "";
    }
    const name = tag === "a" || tag === "symbol" ? "g" : tag;
    if (!drawing.has(name)) {
      incomplete = true;
      return "";
    }
    if (gradient.has(name) && !gradients.has(attr(n, "id"))) return "";
    if (name === "stop" && ++stops > 1024) throw new Error("Drawing gradient");
    if (!defsOnly && shapes.has(name)) drawable++;
    const body = n.childNodes
      .map((child) => draw(child, depth + 1, ref, name === "text" || name === "tspan", defsOnly || name === "defs"))
      .join("");
    return "<" + name + attributes(n) + ">" + body + "</" + name + ">";
  };
  const content = root.childNodes.map((n) => draw(n, 1, false, false, false)).join("");
  if (!drawable || content.length > 2 * 1024 * 1024) throw new Error("No visible drawing");
  const body =
    '<svg xmlns="' +
    ns +
    '" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="' +
    view +
    '"' +
    attributes(root) +
    ">" +
    content +
    "</svg>";
  return { body, diagram: { width, height, title, incomplete } };
}
