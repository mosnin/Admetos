import { openArchive } from "../archive";
import { encoder, appendXml, escapeXml as esc, pack, readParts, xmlHead, rel, relationships, relns, type Parts } from "../native-package";
import { columnLabel } from "../table";
import { dataRows, series, type Book, type Result, type Sheet, type View } from "./model";

const drawing = "http://schemas.openxmlformats.org/drawingml/2006/";
function types(p: Parts, path: string, content: string) {
  appendXml(
    p,
    "[Content_Types].xml",
    "</Types>",
    '<Override PartName="/' + path + '" ContentType="application/vnd.openxmlformats-officedocument.' + content + '+xml"/>',
  );
}
function validate(tab: Sheet) {
  if (!tab.rules.length) return "";
  return (
    '<dataValidations count="' +
    tab.rules.length +
    '">' +
    tab.rules
      .map((r) => {
        const col = columnLabel(r.column);
        const [restriction, expression, message] =
          r.kind === "list"
            ? ['type="list"', "<formula1>&quot;" + esc(r.choices.join(",")) + "&quot;</formula1>", "Choose a value in the list."]
            : r.kind === "whole"
              ? [
                  'type="whole" operator="between"',
                  "<formula1>-999999999999999</formula1><formula2>999999999999999</formula2>",
                  "Enter a whole number.",
                ]
              : r.kind === "positive"
                ? ['type="decimal" operator="greaterThanOrEqual"', "<formula1>0</formula1>", "Enter zero or a positive number."]
                : ['type="decimal" operator="between"', "<formula1>0</formula1><formula2>1</formula2>", "Enter 0% to 100%."];
        return (
          "<dataValidation " +
          restriction +
          ' allowBlank="1" showErrorMessage="1" errorTitle="Check this value" error="' +
          message +
          '" sqref="' +
          col +
          "2:" +
          col +
          Math.max(tab.rows, 2) +
          '">' +
          expression +
          "</dataValidation>"
        );
      })
      .join("") +
    "</dataValidations>"
  );
}
function excelChart(t: Sheet, readings: View[number]) {
  const chart = t.chart!;
  const points = series(t, readings, chart);
  const ref = (c: number) => "'" + t.name + "'!$" + columnLabel(c) + "$2:$" + columnLabel(c) + "$" + (dataRows(t) + 1);
  const cache = (numbers: boolean) =>
    '<c:ptCount val="' +
    dataRows(t) +
    '"/>' +
    points.map((p) => '<c:pt idx="' + (p.row - 1) + '"><c:v>' + (numbers ? p.n : esc(p.label)) + "</c:v></c:pt>").join("");
  const cats = "<c:cat><c:strRef><c:f>" + ref(chart.labels) + "</c:f><c:strCache>" + cache(false) + "</c:strCache></c:strRef></c:cat>";
  const nums =
    "<c:val><c:numRef><c:f>" +
    ref(chart.values) +
    "</c:f><c:numCache><c:formatCode>General</c:formatCode>" +
    cache(true) +
    "</c:numCache></c:numRef></c:val>";
  const ser =
    '<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>' +
    esc(readings[String(chart.values)]?.text || chart.title) +
    "</c:v></c:tx>" +
    cats +
    nums +
    "</c:ser>";
  const axisIds = '<c:axId val="708"/><c:axId val="709"/>';
  const axis = (id: number, at: string, cross: number) =>
    '<c:axId val="' +
    id +
    '"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="' +
    at +
    '"/><c:tickLblPos val="nextTo"/><c:crossAx val="' +
    cross +
    '"/><c:crosses val="autoZero"/>';
  const axes = "<c:catAx>" + axis(708, "b", 709) + "</c:catAx><c:valAx>" + axis(709, "l", 708) + "</c:valAx>";
  const plot =
    chart.kind === "pie"
      ? '<c:pieChart><c:varyColors val="1"/>' + ser + "</c:pieChart>"
      : chart.kind === "line"
        ? '<c:lineChart><c:grouping val="standard"/>' + ser + axisIds + "</c:lineChart>" + axes
        : '<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>' + ser + axisIds + "</c:barChart>" + axes;
  return (
    xmlHead +
    '<c:chartSpace xmlns:c="' +
    drawing +
    'chart" xmlns:a="' +
    drawing +
    'main"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>' +
    esc(chart.title) +
    "</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:layout/>" +
    plot +
    "</c:plotArea>" +
    (chart.kind === "pie" ? '<c:legend><c:legendPos val="r"/></c:legend>' : "") +
    '<c:plotVisOnly val="1"/></c:chart></c:chartSpace>'
  );
}
function draw(p: Parts, tab: Sheet, i: number, view: View[number]) {
  const shapeId = "drawing" + i + ".xml";
  const graphicId = "chart" + i + ".xml";
  const graphFile = "xl/charts/" + graphicId;
  const drawFile = "xl/drawings/" + shapeId;
  types(p, graphFile, "drawingml.chart");
  types(p, drawFile, "drawing");
  const x = 1 + Math.max(1, ...Object.keys(tab.cells).map((key) => Number(key) % 64));
  const from = "<xdr:from><xdr:col>" + x + "</xdr:col><xdr:colOff>100000</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>";
  p.set(graphFile, encoder.encode(excelChart(tab, view)));
  p.set(
    drawFile,
    encoder.encode(
      xmlHead +
        '<xdr:wsDr xmlns:xdr="' +
        drawing +
        'spreadsheetDrawing" xmlns:a="' +
        drawing +
        'main" xmlns:c="' +
        drawing +
        'chart" xmlns:r="' +
        relns +
        '"><xdr:oneCellAnchor>' +
        from +
        '<xdr:ext cx="5400000" cy="3120000"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart ' +
        i +
        '"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="' +
        drawing +
        'chart"><c:chart r:id="rChart"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>',
    ),
  );
  p.set("xl/drawings/_rels/" + shapeId + ".rels", encoder.encode(relationships(rel("rChart", "chart", "../charts/" + graphicId))));
  const relPath = "xl/worksheets/_rels/sheet" + i + ".xml.rels";
  const link = rel("rPlot", "drawing", "../drawings/" + shapeId);
  if (p.has(relPath)) appendXml(p, relPath, "</Relationships>", link);
  else p.set(relPath, encoder.encode(relationships(link)));
  return '<drawing r:id="rPlot"/>';
}
export async function output(book: Book, result: Result) {
  if (!result.bytes) throw Error("Missing export.");
  const a = await openArchive(new Uint8Array(result.bytes).buffer);
  const parts = await readParts(a).finally(() => a.close());
  for (const [index, tab] of book.tabs.entries()) {
    const id = index + 1;
    const tags = validate(tab) + (tab.chart ? draw(parts, tab, id, result.view[index]!) : "");
    if (tags) appendXml(parts, "xl/worksheets/sheet" + id + ".xml", "</worksheet>", tags);
  }
  return pack(parts, "xl/_rels/workbook.xml.rels", "workbook", book);
}
