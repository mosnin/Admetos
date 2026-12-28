import type { Node as Doc } from "prosemirror-model";
import { encoder, escapeXml as esc, pack, rel, relns, relationships, xmlHead, type Parts } from "../native-package";
import { checkDocument, writerData, cleanHref } from "./model";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/";
const childXml = (doc: Doc, f: (node: Doc, index: number) => string) => {
  let result = "";
  doc.forEach((node, _offset, index) => (result += f(node, index)));
  return result;
};
const value = (tag: string, s: string | number) => `<w:${tag} w:val="${esc(String(s))}"/>`;
const jc = (n: Doc) => value("jc", n.attrs.align === "justify" ? "both" : (n.attrs.align ?? "left"));
function styleSheet() {
  const normal = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="148" w:line="306" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:color w:val="202735"/><w:sz w:val="23"/></w:rPr></w:style>`;
  const headings = [48, 35, 28]
    .map(
      (sz, i) =>
        `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="110"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:color w:val="${i === 2 ? "415678" : "172338"}"/><w:sz w:val="${sz}"/></w:rPr></w:style>`,
    )
    .join("");
  const quote = `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="20" w:space="10" w:color="93A6C1"/></w:pBdr><w:ind w:left="340"/></w:pPr><w:rPr><w:i/><w:color w:val="435976"/></w:rPr></w:style>`;
  return `<w:styles xmlns:w="${w}">${normal + headings + quote}</w:styles>`;
}
function numbering(lists: { depth: number; ordered: boolean }[]) {
  const levels = lists.map(
    ({ depth, ordered }, i) =>
      `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${ordered ? "decimal" : "bullet"}"/><w:lvlText w:val="${ordered ? "%1." : "•"}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(depth + 1) * 480}" w:hanging="285"/></w:pPr></w:lvl></w:abstractNum>`,
  );
  const uses = lists.map((_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i}"/></w:num>`);
  return `<w:numbering xmlns:w="${w}">${levels.join("") + uses.join("")}</w:numbering>`;
}
function drawingXml(index: number, alt: string, cx: number, cy: number) {
  const size = `cx="${cx}" cy="${cy}"`;
  const file = `id="${index}" name="Picture ${index}" descr="${esc(alt)}"`;
  return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr ${file}/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="${drawing}picture"><pic:pic><pic:nvPicPr><pic:cNvPr ${file}/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img${index}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
}
const types = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${["document", "styles", "numbering", "footer"].map((p) => `<Override PartName="/word/${p}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${p === "document" ? "document.main" : p}+xml"/>`).join("")}</Types>`;
const borders = ["top", "bottom", "left", "right", "insideH", "insideV"]
  .map((edge) => `<w:${edge} w:val="single" w:sz="5" w:color="D3DAE6"/>`)
  .join("");
const footer = `<w:ftr xmlns:w="${w}"><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`;
const page = `<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:bottom="1300" w:left="1300" w:right="1300" w:header="640" w:footer="640" w:gutter="0"/></w:sectPr>`;

/** Generate standard WordprocessingML from a checked editor tree. No HTML,
 * scripts, object references, remote resources or uploaded XML are copied. */
export async function wordFile(doc: Doc, origin: string) {
  checkDocument(doc);
  const parts: Parts = new Map();
  const write = (key: string, content: string) => parts.set(key, encoder.encode(xmlHead + content));
  const lists: { depth: number; ordered: boolean }[] = [];
  let images = 0;
  let relations = ["styles", "numbering", "footer"].map((k) => rel(k, k, k + ".xml")).join("");
  const links = new Map<string, string>();
  const run = (n: Doc, head = false) => {
    if (n.type.name === "hard_break") return "<w:r><w:br/></w:r>";
    const has = (name: string) => n.marks.find((m) => m.type.name === name);
    const target = cleanHref(has("link")?.attrs.href);
    const color = has("color")?.attrs.ink?.slice(1) ?? (target ? "234E94" : undefined);
    const prop = [
      has("code") ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : "",
      head || has("bold") ? "<w:b/>" : "",
      has("italic") ? "<w:i/>" : "",
      has("strike") ? "<w:strike/>" : "",
      color ? value("color", color.toUpperCase()) : "",
      has("highlight") ? value("highlight", "yellow") : "",
      has("underline") || target ? value("u", "single") : "",
    ].join("");
    const inline = esc(n.text ?? "")
      .replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">')
      .replace(/\r\n?|\n/g, '</w:t><w:br/><w:t xml:space="preserve">');
    const text = `<w:r>${prop ? "<w:rPr>" + prop + "</w:rPr>" : ""}<w:t xml:space="preserve">${inline}</w:t></w:r>`;
    if (!target) return text;
    let id = links.get(target);
    if (!id) {
      id = "link" + (links.size + 1);
      const url = new URL(target, origin);
      if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
        throw Error("Invalid link.");
      relations += `<Relationship Id="${id}" Type="${relns}/hyperlink" Target="${esc(url.href)}" TargetMode="External"/>`;
      links.set(target, id);
    }
    return `<w:hyperlink r:id="${id}">${text}</w:hyperlink>`;
  };
  function block(n: Doc, depth = 0, number = 0, header = false): string {
    const name = n.type.name;
    switch (name) {
      case "paragraph":
      case "heading":
      case "quote": {
        const style = name === "heading" ? "Heading" + n.attrs.level : name === "quote" ? "Quote" : "Normal";
        const list = number
          ? '<w:numPr><w:ilvl w:val="0"/>' + value("numId", number) + "</w:numPr>"
          : depth
            ? `<w:ind w:left="${depth * 480}"/>`
            : "";
        return `<w:p><w:pPr>${value("pStyle", style)}${list}${jc(n)}</w:pPr>${childXml(n, (t) => run(t, header))}</w:p>`;
      }
      case "ordered_list":
      case "bullet_list": {
        const id = lists.push({ ordered: name === "ordered_list", depth });
        return childXml(n, (item) => childXml(item, (p, i) => block(p, depth + 1, i ? 0 : id)));
      }
      case "rule":
        return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:color="ADBED0"/></w:pBdr></w:pPr></w:p>';
      case "page_break":
        return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      case "figure": {
        const image = Uint8Array.from(atob(n.attrs.src.slice(22)), (c) => c.charCodeAt(0));
        const view = new DataView(image.buffer);
        const width = view.getUint32(16),
          height = view.getUint32(20);
        const ratio = Math.min((5909300 * n.attrs.size) / 100 / width, 8550000 / height);
        const id = ++images;
        parts.set("word/media/image" + id + ".png", image);
        relations += rel("img" + id, "image", "media/image" + id + ".png");
        return `<w:p><w:pPr>${jc(n)}</w:pPr><w:r>${drawingXml(id, n.attrs.alt, Math.round(width * ratio), Math.round(height * ratio))}</w:r></w:p>`;
      }
      case "table": {
        const cols = n.firstChild!.childCount;
        const size = Math.floor(9306 / cols);
        const cells = childXml(
          n,
          (row) =>
            `<w:tr>${row.firstChild!.type.name === "table_header" ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${childXml(row, (td) => {
              const head = td.type.name === "table_header";
              return `<w:tc><w:tcPr><w:tcW w:w="${size}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:fill="E7EDF6"/>' : ""}</w:tcPr>${childXml(td, (p) => block(p, 0, 0, head))}</w:tc>`;
            })}</w:tr>`,
        );
        return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${size}"/>`.repeat(cols)}</w:tblGrid>${cells}</w:tbl><w:p/>`;
      }
      default:
        throw Error("Unsupported content.");
    }
  }
  const body = childXml(doc, (n) => block(n));
  write("[Content_Types].xml", types);
  parts.set("_rels/.rels", encoder.encode(relationships(rel("document", "officeDocument", "word/document.xml"))));
  write(
    "word/document.xml",
    `<w:document xmlns:w="${w}" xmlns:r="${relns}" xmlns:wp="${drawing}wordprocessingDrawing" xmlns:a="${drawing}main" xmlns:pic="${drawing}picture"><w:body>${body}${page}</w:body></w:document>`,
  );
  write("word/styles.xml", styleSheet());
  write("word/footer.xml", footer);
  write("word/numbering.xml", numbering(lists));
  const path = "word/_rels/document.xml.rels";
  parts.set(path, encoder.encode(relationships(relations)));
  return pack(parts, path, "writer", writerData(doc));
}
