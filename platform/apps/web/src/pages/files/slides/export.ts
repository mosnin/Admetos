import Pptx from "pptxgenjs";
import { docData, type Deck, fitImage, color } from "./model";
import { openArchive } from "../archive";
import { readParts, pack } from "../native-package";
const pos = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x / 96, y: r.y / 96, w: r.w / 96, h: r.h / 96 });
const hex = (s: string) => s.slice(1).toUpperCase();
/** All images are inline, validated PNGs. No external paths are passed to
 * the exporter. A reopened foreign presentation keeps its own source. */
export async function powerpoint(data: Deck) {
  const deck = docData(data);
  const ppt = new Pptx();
  ppt.layout = "LAYOUT_WIDE";
  ppt.author = "Admetos Files";
  ppt.company = "Admetos";
  ppt.subject = "Presentation";
  ppt.title = "Presentation";
  for (const slide of deck.slides) {
    const page = ppt.addSlide();
    page.background = { color: hex(color(slide.theme, "paper")) };
    if (slide.notes) page.addNotes(slide.notes);
    for (const b of slide.layers) {
      if (b.kind === "image") {
        page.addImage({ ...pos(fitImage(b.src, b)), data: b.src, altText: b.alt });
      } else if (b.kind === "text") {
        if (!b.text) continue;
        page.addText(b.text, {
          ...pos(b),
          fontFace: b.font,
          fontSize: b.size * 0.75,
          bold: b.bold,
          italic: b.italic,
          align: b.align,
          valign: "top",
          color: hex(color(slide.theme, b.color)),
          margin: 0,
          paraSpaceAfter: 0,
          paraSpaceBefore: 0,
          wrap: true,
          fit: "shrink",
          isTextBox: true,
          lineSpacing: b.size * 0.86,
        });
      } else {
        const fill = hex(color(slide.theme, b.color));
        page.addShape(b.kind === "box" ? ppt.ShapeType.rect : ppt.ShapeType.ellipse, {
          ...pos(b),
          fill: { color: fill },
          line: { type: "none" },
        });
      }
    }
  }
  const bin = await ppt.write({ outputType: "arraybuffer", compression: true });
  if (!(bin instanceof ArrayBuffer)) throw Error("No presentation data.");
  const zip = await openArchive(bin);
  try {
    const parts = await readParts(zip);
    return await pack(parts, "ppt/_rels/presentation.xml.rels", "slides", deck);
  } finally {
    await zip.close();
  }
}
