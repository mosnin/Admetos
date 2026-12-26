import Papa from "papaparse";

export interface Worksheet {
  name: string;
  rows: string[][];
  truncated?: boolean;
}

export const rowLimit = 10000;
export const columnLimit = 256;
export const cellLimit = 150000;

export function columnLabel(index: number): string {
  let label = "";
  for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) label = String.fromCharCode(65 + ((i - 1) % 26)) + label;
  return label;
}

export function readDelimited(text: string, tsv = false) {
  // Limit total cells as well as rows. A clipped preview must never be
  // written back as though the whole sheet was present.
  const rows: string[][] = [];
  let delimiter = tsv ? "\t" : ",";
  let newline = text.includes("\r\n") ? "\r\n" : "\n";
  let cells = 0;
  let truncated = false;
  let malformed = false;
  const bom = text.startsWith("\ufeff");
  Papa.parse<string[]>(text, {
    delimiter: tsv ? "\t" : "",
    delimitersToGuess: [",", ";", "\t", "|"],
    skipEmptyLines: false,
    step(result, parser) {
      if (result.errors.some((e) => e.type === "Quotes")) malformed = true;
      if (result.meta.delimiter) delimiter = result.meta.delimiter;
      if (result.meta.linebreak) newline = result.meta.linebreak;
      if (result.data.length > columnLimit) truncated = true;
      const row = result.data.slice(0, columnLimit);
      cells += row.length;
      if (rows.length >= rowLimit || cells > cellLimit) {
        truncated = true;
        parser.abort();
        return;
      }
      rows.push(row);
    },
  });
  return { rows, delimiter, newline, truncated, malformed, bom };
}

export function delimitedText(data: string[][], opts: { delimiter: string; newline: string; bom?: boolean; escapeFormulae?: boolean }) {
  return (
    (opts.bom ? "\ufeff" : "") +
    Papa.unparse(data, { delimiter: opts.delimiter, newline: opts.newline, header: false, escapeFormulae: !!opts.escapeFormulae })
  );
}

export interface CellPosition {
  tab: number;
  row: number;
  column: number;
}

export function findCells(sheets: Worksheet[], query: string): CellPosition[] {
  const found: CellPosition[] = [];
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return found;
  for (let tab = 0; tab < sheets.length; tab++) {
    const rows = sheets[tab]!.rows;
    for (let row = 0; row < rows.length; row++) {
      const cells = rows[row]!;
      for (let column = 0; column < cells.length; column++) {
        if (cells[column]?.toLocaleLowerCase().includes(needle)) found.push({ tab, row, column });
      }
    }
  }
  return found;
}

export function cellPosition(address: string, tab: number, height: number, width: number): CellPosition | null {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,4})$/.exec(address.trim().toUpperCase());
  if (!match) return null;
  let column = 0;
  for (const letter of match[1]!) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  return row <= height && column <= width ? { tab, row: row - 1, column: column - 1 } : null;
}

/** Sort whole rows. Keep blank cells last in both directions. */
export function sortedRows(rows: string[][], column: number, header: boolean, ascending: boolean) {
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const leading = header ? 1 : 0;
  const sorted = rows.slice(leading).sort((a, b) => {
    const x = a[column]?.trim() ?? "";
    const y = b[column]?.trim() ?? "";
    if (!x || !y) return Number(!x) - Number(!y);
    const numeric = Number.isFinite(Number(x)) && Number.isFinite(Number(y));
    return (ascending ? 1 : -1) * (numeric ? Number(x) - Number(y) : order.compare(x, y));
  });
  return rows.slice(0, leading).concat(sorted);
}
