import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";

/**
 * Watermarked copies (ADR 0078 decision 11), with pdf-lib (MIT). Every page
 * is stamped with the viewer's pseudonym, the workspace's name and the time
 * the copy was made: once across the page, lightly, and once as a footer
 * line. A PNG or JPEG becomes a one-page PDF stamped the same way. Anything
 * else cannot be watermarked, and is not served where a watermark is
 * required.
 *
 * What this does and does not do, in the words Candor uses everywhere: a
 * watermark deters and traces. It does not prevent copying; a camera or a
 * retyped page defeats any watermark. Candor never says "prevents".
 */
export const WATERMARKABLE = new Set(["application/pdf", "image/png", "image/jpeg"]);
/** Larger files are not watermarked in a Worker's memory; such an item is served only where no watermark is required. */
export const MAX_WATERMARK_BYTES = 25 * 1024 * 1024;

export interface Stamp {
  /** `gst_…`: who the copy is for. Never an address. */
  pseudonym: string;
  /** The workspace's name as its trust page gives it. */
  company: string;
  /** ISO 8601 UTC. */
  at: string;
}

/** The one line printed on every page. Printable ASCII only: the standard fonts encode nothing else. */
export function stampLine(s: Stamp): string {
  const company = s.company.replace(/[^\x20-\x7e]/g, "?").slice(0, 80);
  return `${company} - for ${s.pseudonym} - ${s.at} - confidential, under NDA`;
}

export async function watermark(bytes: Uint8Array, mediaType: string, s: Stamp): Promise<Uint8Array> {
  const type = mediaType.split(";")[0]!.trim().toLowerCase();
  if (!WATERMARKABLE.has(type)) throw new Error(`cannot watermark ${type}`);
  if (bytes.length > MAX_WATERMARK_BYTES) throw new Error("too large to watermark");
  let doc: PDFDocument;
  if (type === "application/pdf") {
    // An encrypted PDF is refused rather than stamped blind.
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } else {
    doc = await PDFDocument.create();
    const img = type === "image/png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
    const page = doc.addPage([img.width * scale, img.height * scale + 24]);
    page.drawImage(img, { x: 0, y: 24, width: img.width * scale, height: img.height * scale });
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const line = stampLine(s);
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const across = Math.max(8, Math.min(28, (Math.hypot(width, height) * 0.8) / Math.max(1, font.widthOfTextAtSize(line, 1))));
    const w = font.widthOfTextAtSize(line, across);
    const angle = Math.atan2(height, width);
    page.drawText(line, {
      x: width / 2 - (Math.cos(angle) * w) / 2,
      y: height / 2 - (Math.sin(angle) * w) / 2,
      size: across,
      font,
      color: rgb(0.55, 0.55, 0.55),
      opacity: 0.22,
      rotate: degrees((angle * 180) / Math.PI),
    });
    page.drawText(line, { x: 12, y: 8, size: 7, font, color: rgb(0.35, 0.35, 0.35), opacity: 0.9 });
  }
  doc.setProducer("Candor");
  doc.setSubject(`Watermarked for ${s.pseudonym}`);
  return doc.save({ useObjectStreams: false });
}
