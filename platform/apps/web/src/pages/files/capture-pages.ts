import { MiB } from "./formats";
export const pageLimit = 8;
export const scanLimit = 12 * MiB;
export type Crop = { left: number; right: number; top: number; bottom: number };
export const full = (): Crop => ({ left: 0, right: 100, top: 0, bottom: 100 });
export type ScanPage = { raw: Blob; id: string; width: number; height: number; turns: number; crop: Crop; ink: boolean };
export function dimensions(page: ScanPage) {
  const { width: w, height: h, turns } = page;
  return turns % 2 ? { width: h, height: w } : { width: w, height: h };
}
function jpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob?.type === "image/jpeg" ? resolve(blob) : reject(new Error("Unable to convert image."))), "image/jpeg", 0.9),
  );
}
const fresh = (w: number, h: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("A camera preview isn’t available here.");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, w, h);
  return { canvas, ctx };
};
export async function preparePage(input: File): Promise<ScanPage> {
  if (!/^image\/(?:png|jpe?g|webp|heic|heif|avif|bmp)$/i.test(input.type) || input.size > 24 * MiB)
    throw new Error("Choose a photo up to 24 MiB in a format this browser can display.");
  const img = await createImageBitmap(input, { imageOrientation: "from-image" }).catch(() => null);
  if (!img) throw new Error("Try a JPEG, PNG or WebP photo.");
  try {
    if (img.width * img.height > 55000000 || img.width < 32 || img.height < 32)
      throw new Error("Choose a photo between 32 pixels per side and 55 megapixels.");
    const scale = Math.min(1, 2100 / Math.max(img.width, img.height));
    const width = Math.round(img.width * scale),
      height = Math.round(img.height * scale);
    const { ctx, canvas } = fresh(width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const raw = await jpeg(canvas);
    canvas.width = canvas.height = 1;
    return { id: crypto.randomUUID(), width, height, raw, turns: 0, crop: full(), ink: false };
  } finally {
    img.close();
  }
}
export async function renderPage(page: ScanPage, whole = false) {
  const image = await createImageBitmap(page.raw);
  try {
    const { width, height } = dimensions(page),
      crop = whole ? full() : page.crop;
    const { ctx, canvas } = fresh(Math.round((width * (crop.right - crop.left)) / 100), Math.round((height * (crop.bottom - crop.top)) / 100));
    ctx.translate(width * (0.5 - crop.left / 100), height * (0.5 - crop.top / 100));
    ctx.rotate((page.turns * Math.PI) / 2);
    ctx.drawImage(image, -image.width / 2, -image.height / 2);
    if (page.ink) {
      const raster = ctx.getImageData(0, 0, canvas.width, canvas.height),
        rgb = raster.data;
      for (let i = 0; i < rgb.length; i += 4) {
        const value = (rgb[i]! * 0.2126 + rgb[i + 1]! * 0.7152 + rgb[i + 2]! * 0.0722 - 125) * 1.42 + 141;
        rgb[i] = rgb[i + 1] = rgb[i + 2] = value;
      }
      ctx.putImageData(raster, 0, 0);
    }
    return canvas;
  } finally {
    image.close();
  }
}
type Photo = { width: number; height: number; image: Blob };
// Generate only a page tree and explicit JPEG image streams. No filenames,
// location information, original metadata, attachments or executable actions.
export function imagePdf(pages: Photo[]) {
  if (!pages.length || pages.length > pageLimit) throw new Error("Choose up to eight pages.");
  const pieces: BlobPart[] = [],
    offsets = [0];
  let size = 0;
  const append = (s: string | Blob) => {
    pieces.push(s);
    size += typeof s === "string" ? s.length : s.size;
  };
  const object = (code: string, data?: Blob | string) => {
    offsets.push(size);
    append(offsets.length - 1 + " 0 obj\n" + code);
    if (data !== undefined) {
      append("\nstream\n");
      append(data);
      append("\nendstream");
    }
    append("\nendobj\n");
  };
  append("%PDF-1.4\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => i * 3 + 3 + " 0 R").join(" ")}] >>`);
  pages.forEach(({ width, height, image }, i) => {
    if (image.type !== "image/jpeg" || !image.size || ![height, width].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 2100))
      throw new Error("Invalid page.");
    const w = (width * 0.36).toFixed(2),
      h = (height * 0.36).toFixed(2),
      id = 3 + i * 3;
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Photo ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`,
    );
    object(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.size} >>`,
      image,
    );
    const content = `q ${w} 0 0 ${h} 0 0 cm /Photo Do Q`;
    object(`<< /Length ${content.length} >>`, content);
  });
  const xref = size;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const off of offsets.slice(1)) append(String(off).padStart(10, "0") + " 00000 n \n");
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(pieces, { type: "application/pdf" });
}
export async function preparePdf(pages: ScanPage[], signal: AbortSignal) {
  const photos: Photo[] = [];
  for (const page of pages) {
    signal.throwIfAborted();
    if (!page.turns && !page.ink && Object.values(page.crop).every((n) => n === 0 || n === 100)) {
      photos.push({ image: page.raw, width: page.width, height: page.height });
      continue;
    }
    const canvas = await renderPage(page);
    photos.push({ image: await jpeg(canvas), width: canvas.width, height: canvas.height });
    canvas.width = canvas.height = 1;
  }
  const pdf = imagePdf(photos);
  if (pdf.size > scanLimit) throw new Error("Choose fewer pages. The combined PDF can be up to 12 MiB.");
  return pdf;
}
