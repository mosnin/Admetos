// Small, generated test documents. No customer files or network downloads.
import { zipStream } from "../../apps/drive/src/zip.ts";

export const bytes = (text) => new TextEncoder().encode(text);
export async function zip(parts) {
  const entries = (Array.isArray(parts) ? parts : Object.entries(parts)).map(([path, value]) => ({ path, open: async () => new Blob([value]).stream() }));
  return new Uint8Array(await new Response(zipStream(entries, Date.now())).arrayBuffer());
}
export function pdf(second = "Workshop schedule", options = {}) {
  const page = (n, extra = "") =>
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /MediaBox [0 0 595 842] /Contents " + n + " 0 R " + extra + " >>";
  const form = options.field ? "/AcroForm << /Fields [8 0 R] /DR << /Font << /F1 3 0 R >> >> /DA (/F1 13 Tf 0 g) >>" : "";
  const text = (s) => {
    const body = "BT /F1 30 Tf 56 740 Td (" + s + ") Tj ET\n";
    return "<< /Length " + body.length + " >>\nstream\n" + body + "endstream";
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R " + form + " >>",
    "<< /Type /Pages /Kids [4 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    page(6, form ? "/Annots [8 0 R]" : ""),
    page(7, options.rotate ? "/Rotate 90 /CropBox [20 60 570 800]" : ""),
    text("Field research"),
    text(second),
  ];
  if (form)
    objects.push(
      "<< /Type /Annot /Subtype /Widget /Rect [56 630 270 660] /T (Researcher) /P 4 0 R /F 4 " +
        (options.field === "signature" ? "/FT /Sig" : "/FT /Tx /V (A. Rivera) /DA (/F1 13 Tf 0 g)") +
        " >>",
    );
  let document = "%PDF-1.4\n";
  let table = "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  objects.forEach((object, i) => {
    table += String(document.length).padStart(10, "0") + " 00000 n \n";
    document += i + 1 + " 0 obj\n" + object + "\nendobj\n";
  });
  return bytes(
    document + table + "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + document.length + "\n%%EOF\n",
  );
}
export function silence(seconds) {
  const samples = 8000 * seconds;
  const wav = Buffer.alloc(44 + samples);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  wav.fill(128, 44);
  return wav;
}

// Record a short silent color test using the same browser used to play it.
export async function media(page, audioSeconds = 1) {
  const result = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const paint = canvas.getContext("2d");
    const draw = (n) => {
      paint.fillStyle = "#132d47";
      paint.fillRect(0, 0, 640, 360);
      paint.fillStyle = "#f4b479";
      paint.beginPath();
      paint.arc(300 + n * 4, 155, 92, 0, Math.PI * 2);
      paint.fill();
      paint.fillStyle = "#73ac9c";
      paint.beginPath();
      paint.moveTo(0, 200);
      paint.bezierCurveTo(190, 320, 460, 106, 640, 222);
      paint.lineTo(640, 360);
      paint.lineTo(0, 360);
      paint.closePath();
      paint.fill();
    };
    draw(0);
    const image = canvas.toDataURL("image/png").split(",")[1];
    const stream = canvas.captureStream(16);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const done = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = reject;
    });
    recorder.start();
    for (let n = 1; n <= 16; n++) {
      draw(n);
      await new Promise((r) => setTimeout(r, 62));
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach((track) => track.stop());
    const video = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(new Blob(chunks));
    });
    return { image, video };
  });
  return {
    "Sunset.png": Buffer.from(result.image, "base64"),
    "Motion.webm": Buffer.from(result.video, "base64"),
    "Sound check.wav": silence(audioSeconds),
  };
}

export async function documents() {
  return {
    "Project.pdf": pdf(),
    "Guide.md": bytes(
      "# Fieldwork\n\nA **research** note.\n\n![diagram](https://images.example.test/not-requested)\n\n<script>window.inDocument=true</script>",
    ),
    "Search.ts": bytes("export function search(term: string) { return term.trim(); }"),
    "Data.tsv": bytes('Name\tNote\nRobin\t"First\tsecond"'),
    "Empty.txt": bytes(""),
    "Offline.binary": new Uint8Array([0, 255, 16, 0]),
    "Archive.zip": await zip({ "Research/Overview.txt": "Archive copy", "Notes.md": "# Fieldwork" }),
    "Brief.docx": await zip({
      "word/document.xml":
        '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Workshop proposal</w:t></w:r></w:p></w:body></w:document>',
    }),
    "Slides.pptx": await zip({
      "ppt/slides/slide1.xml": '<a:sld xmlns:a="urn:slides"><a:p><a:r><a:t>Study locations</a:t></a:r></a:p></a:sld>',
    }),
    "Open document.odt": await zip({
      "content.xml":
        '<office:document-content xmlns:office="urn:office" xmlns:text="urn:text"><office:body><office:text><text:p>Meeting notes</text:p></office:text></office:body></office:document-content>',
    }),
    "Forecast.xlsx": await zip({
      "xl/workbook.xml":
        '<workbook xmlns:r="urn:relations"><sheets><sheet name="Review" r:id="first"/><sheet name="Costs" r:id="second"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="first" Target="worksheets/sheet2.xml"/><Relationship Id="second" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet2.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Team</t></is></c></row></sheetData></worksheet>',
      "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Travel</t></is></c><c r="B1"><f>12+15</f><v>27</v></c></row></sheetData></worksheet>',
    }),
    "Broken.docx": await zip({ "word/document.xml": "<!DOCTYPE invalid><document/>" }),
  };
}
