// Compiled on demand with the Web app's local dependencies. Generate ordinary
// editable Office documents with the same export and calculation code as Files.
import { initSync } from "@ironcalc/wasm-xlsx";
import { paper, paragraph, table, WORD_TYPE } from "../../apps/web/src/pages/files/writer/model.ts";
import { wordFile } from "../../apps/web/src/pages/files/writer/word.ts";
import { layout, PPT_TYPE } from "../../apps/web/src/pages/files/slides/model.ts";
import { powerpoint } from "../../apps/web/src/pages/files/slides/export.ts";
import { address, BOOK_MIME, imported, parseBook } from "../../apps/web/src/pages/files/workbook/model.ts";
import { calculate } from "../../apps/web/src/pages/files/workbook/calculate.ts";
import { output } from "../../apps/web/src/pages/files/workbook/xlsx.ts";

function slide(style, theme, ...copy) {
  const result = layout(style, theme);
  for (const layer of result.layers) if (layer.kind === "text") layer.text = copy.shift() ?? "";
  return result;
}

export async function office(module, origin) {
  const doc = paper.node("doc", null, [
    paragraph("On the waterfront", 1),
    paragraph("Field Studio  ·  Workshop brief"),
    paragraph("What we’re making", 2),
    paragraph("A pocket guide to the changing shoreline. Each pair will bring back a drawing, a photograph and a short field note."),
    paragraph("The route", 2),
    table(4, 3, [
      ["Stop", "Time", "Activity"],
      ["Pier", "09:00", "Meet at the steps"],
      ["Salt marsh", "10:30", "Draw the tide line"],
      ["Boathouse", "12:00", "Compare field notes"],
    ]),
    paragraph("Open questions", 2),
    paragraph("Where should the map fold? Which viewpoints are accessible at high tide?"),
  ]);
  const deck = {
    version: 1,
    slides: [
      slide("cover", "Marine", "The shoreline", "A Field Studio workshop"),
      slide("numbers", "Sand", "3", "Stops along the water", "The pier, the salt marsh and the boathouse."),
      slide("statement", "Grove", "Notice where the water leaves a mark.", "Field notes  /  Drawing prompt"),
    ],
  };
  initSync({ module });
  const book = imported([
    {
      name: "Budget",
      rows: [
        ["Item", "Quantity", "Unit cost", "Total"],
        ["Field guides", "24", "3"],
        ["Sketch pads", "12", "5"],
        ["Pencils", "30", "2"],
        ["Total"],
      ],
    },
  ]);
  const cells = book.tabs[0].cells;
  for (let row = 1; row <= 3; row++) {
    cells[address(row, 2)].format = "currency";
    cells[address(row, 3)] = { input: "=B" + (row + 1) + "*C" + (row + 1), format: "currency" };
  }
  cells[address(4, 3)] = { input: "=SUM(D2:D4)", format: "currency", bold: true };
  const checked = parseBook(book);
  const result = calculate(checked, true);
  if (result.view[0][address(4, 3)].amount !== 192) throw Error("Unexpected sample budget");
  return [
    ["Workshop brief.docx", WORD_TYPE, await wordFile(doc, origin)],
    ["Materials.xlsx", BOOK_MIME, await output(checked, result)],
    ["Shoreline.pptx", PPT_TYPE, await powerpoint(deck)],
  ];
}
