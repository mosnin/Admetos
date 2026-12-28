import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

// Parse outside the DOM. Only write known static elements and attributes.
// No URL, frame, form, link, animation, script, SVG or MathML is copied.
// A sandbox with an opaque origin and a deny-by-default CSP is an additional
// boundary. The serialized document is never inserted in the Admetos DOM.
const block = new Set(
  "script style noscript template iframe frame frameset portal object embed applet link meta base form input button textarea select option audio video canvas title head svg math dialog map area picture source track".split(
    " ",
  ),
);
const tags = new Set(
  "div p h1 h2 h3 h4 h5 h6 span i em strong b small u mark s ins del sub sup q time address abbr blockquote pre code kbd samp var br hr article aside header main footer section nav figure figcaption ul ol li dl dt dd table caption thead tbody tfoot tr th td details summary wbr".split(
    " ",
  ),
);
const properties = new Set(
  "color background background-color font-family font-size font-weight font-style font-variant line-height text-align text-transform text-decoration letter-spacing word-spacing white-space overflow-wrap list-style-type display vertical-align margin margin-top margin-bottom margin-left margin-right padding padding-left padding-right padding-top padding-bottom border border-left border-top border-right border-bottom border-color border-radius border-width border-style border-collapse width max-width min-width height max-height min-height flex-direction flex-wrap justify-content align-items align-self gap row-gap column-gap".split(
    " ",
  ),
);
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const token = /^[a-zA-Z_][a-zA-Z0-9_-]{0,59}$/;
function style(s: string) {
  const out: string[] = [];
  for (const declaration of s.slice(0, 4096).split(";").slice(0, 64)) {
    const [key, body, ...rest] = declaration.split(":");
    const name = key?.trim().toLowerCase(),
      value = body?.trim();
    if (rest.length || !name || !properties.has(name) || !value) continue;
    if (!/^[a-zA-Z0-9 .,#%-]{1,120}$/.test(value) || (!/^#[a-fA-F0-9]{3,8}$/.test(value) && /\d{5}|\d[eE]|--/.test(value))) continue;
    if (name === "display" && !/^(block|inline|inline-block|flex|inline-flex|table|table-cell|list-item)$/.test(value)) continue;
    out.push(name + ":" + value);
  }
  return out.join(";");
}
function styles(s: string) {
  // Only simple class, tag and id selectors. Ignore imports and functions.
  const out: string[] = [];
  for (const rule of s.slice(0, 32000).split("}").slice(0, 200)) {
    const [selector, text, ...rest] = rule.split("{");
    if (!selector || !text || rest.length) continue;
    const selectors = selector
      .trim()
      .split(",")
      .map((n) => n.trim());
    if (selectors.length > 8 || selectors.some((n) => !/^[.#]?[a-zA-Z_][a-zA-Z0-9_-]{0,59}$/.test(n))) continue;
    const css = style(text);
    if (css) out.push(selectors.join(",") + "{" + css + "}");
  }
  return out.join("\n");
}
const defaults =
  "*{box-sizing:border-box}body{font:16px/1.6 system-ui,sans-serif;color:#242630;background:white;margin:clamp(16px,5%,54px);overflow-wrap:anywhere}img,table{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:6px 10px}pre{white-space:pre-wrap}blockquote{margin-inline:0;padding-left:16px;border-left:3px solid #96b3e6}hr{border:0;border-top:1px solid #ddd}";
export function staticPage(input: string) {
  if (input.length > 1024 * 1024) throw new Error("Large document");
  const doc = parse(input, { scriptingEnabled: false });
  let count = 0,
    sheets = "",
    images = 0;
  const render = (node: Tree.Node, depth: number): string => {
    if (++count > 25000 || depth > 80) throw new Error("Complex page");
    if (node.nodeName === "#text") return encode((node as Tree.TextNode).value);
    if (!("childNodes" in node)) return "";
    const children = () => node.childNodes.map((child) => render(child, depth + 1)).join("");
    if (!("tagName" in node)) return children();
    const tag = node.tagName;
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") return "";
    if (tag === "style") {
      if (sheets.length < 64000) sheets += styles(node.childNodes.map((c) => ("value" in c ? c.value : "")).join(""));
      return "";
    }
    if (tag === "head") {
      for (const child of node.childNodes) if (child.nodeName === "style") render(child, depth + 1);
      return "";
    }
    if (block.has(tag)) return "";
    const attr = (key: string) => node.attrs.find((a) => a.name === key)?.value ?? "";
    if (tag === "img") {
      const src = attr("src"),
        alt = encode(attr("alt").slice(0, 256));
      return images++ < 40 && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/]+=*$/.test(src)
        ? '<img alt="' + alt + '" src="' + src + '">'
        : alt
          ? " " + alt + " "
          : "";
    }
    if (!tags.has(tag)) return children();
    let attrs = "";
    const css = style(attr("style"));
    if (css) attrs += ' style="' + css + '"';
    const classes = attr("class")
      .split(/\s+/)
      .filter((n) => token.test(n))
      .slice(0, 10);
    if (classes.length) attrs += ' class="' + classes.join(" ") + '"';
    if (token.test(attr("id"))) attrs += ' id="' + attr("id") + '"';
    if (["th", "td"].includes(tag))
      for (const key of ["colspan", "rowspan"]) if (/^[1-9]\d?$/.test(attr(key))) attrs += " " + key + '="' + attr(key) + '"';
    const start = "<" + tag + attrs + ">";
    return tag === "br" || tag === "hr" || tag === "wbr" ? start : start + children() + "</" + tag + ">";
  };
  const body = render(doc, 0);
  return (
    "<!doctype html><meta charset=\"UTF-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'\"><meta name=\"referrer\" content=\"no-referrer\"><style>" +
    defaults +
    sheets +
    "</style><body>" +
    body +
    "</body>"
  );
}
