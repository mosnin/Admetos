// Written for Candor, not derived from Atrium (PROVENANCE.md, "Written new in src/core")
/**
 * The narrow questionnaire schema and the deterministic matcher (ADR 0078
 * decisions 13 and 16, specs/candor.md "Imported question rows").
 *
 * A review arrives as a table (CSV, or the first sheet of an XLSX workbook,
 * src/xlsx.ts) and becomes rows of exactly one shape:
 *   {id, section, text, answerType: yes_no | text | choice | evidence_ref, options?, when?, sourceRow}
 * There is no form builder, no scoring, no field types beyond these four and
 * no template text: Candor parses questionnaires it receives (TellMe owns
 * outbound forms). `when` is the safe expression language (src/core/expr.ts)
 * over the review's own answers (`answers.<row id>`); it has no regular
 * expression operator, so there is no pattern to check for safety.
 *
 * The matcher is pure and deterministic: the same question and the same
 * library always give the same answer. It compares normalised text (Unicode
 * NFKC, lower case, punctuation and common words removed), requires the same
 * answer type, and breaks ties on the answer id. Nothing here calls a model.
 *
 * This module is pure: no I/O, no clock, no randomness.
 */
import { z } from "zod";
import { evaluate, exprSchema, MAX_EXPR_DEPTH, exprDepth, exprPaths, type Expr } from "./expr.js";

export const ANSWER_TYPES = ["yes_no", "text", "choice", "evidence_ref"] as const;
export type AnswerType = (typeof ANSWER_TYPES)[number];

export const QUESTIONNAIRE_LIMITS = {
  rows: 2000,
  text: 4000,
  section: 200,
  options: 50,
  option: 200,
  id: 64,
  /** The largest file a review is read from. */
  bytes: 5 * 1024 * 1024,
} as const;

export const QuestionRow = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    section: z.string().max(QUESTIONNAIRE_LIMITS.section),
    text: z.string().min(1).max(QUESTIONNAIRE_LIMITS.text),
    answerType: z.enum(ANSWER_TYPES),
    options: z.array(z.string().min(1).max(QUESTIONNAIRE_LIMITS.option)).min(2).max(QUESTIONNAIRE_LIMITS.options).optional(),
    when: exprSchema.optional(),
    /** The row's number in the source table, counting the header as row 1. */
    sourceRow: z.number().int().min(1),
  })
  .strict()
  .refine((r) => (r.answerType === "choice") === (r.options !== undefined), "options come with answerType choice, and only with it");
export type QuestionRow = z.infer<typeof QuestionRow>;

export interface ImportProblem {
  row: number;
  message: string;
}

// ---- CSV -------------------------------------------------------------------------------

/**
 * RFC 4180 CSV into rows of cells: quoted fields with doubled quotes and line
 * breaks inside them, CRLF or LF, a leading byte-order mark dropped. Cells
 * are text and never evaluated: a cell starting with `=` stays text.
 */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") {
      quoted = true;
      i++;
      continue;
    }
    if (ch === ",") {
      row.push(cell);
      cell = "";
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += ch;
    i++;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---- table to rows ---------------------------------------------------------------------

type Column = "id" | "section" | "text" | "answerType" | "options" | "when";

/** Header names, normalised, that name each column. A table needs a question column; the rest are optional. */
const HEADERS: Record<Column, readonly string[]> = {
  id: ["id", "ref", "reference", "number", "no", "question id", "question number", "item"],
  section: ["section", "category", "domain", "area", "topic", "control"],
  text: ["question", "text", "prompt", "question text", "requirement"],
  answerType: ["type", "answer type", "answertype", "answer_type", "format", "response type"],
  options: ["options", "choices", "allowed answers", "values"],
  when: ["when", "condition", "show if", "applies if"],
};

const headerName = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/[_\s]+/g, " ");

/** An answer type as people write it in a questionnaire, or null. */
export function normalizeAnswerType(raw: string): AnswerType | null {
  const s = raw.normalize("NFKC").trim().toLowerCase().replace(/[\s/_-]+/g, " ");
  if (s === "") return "text";
  if (["yes no", "yesno", "y n", "boolean", "bool", "yes no na", "yes no n a"].includes(s)) return "yes_no";
  if (["text", "free text", "freetext", "narrative", "comment", "string", "long text", "short text"].includes(s)) return "text";
  if (["choice", "multiple choice", "single choice", "select", "dropdown", "list", "enum"].includes(s)) return "choice";
  if (["evidence", "evidence ref", "evidence reference", "document", "attachment", "upload", "file"].includes(s)) return "evidence_ref";
  return null;
}

/** A row id as a path segment of `answers.<id>`: letters, digits and underscores only. */
export function normalizeRowId(raw: string): string {
  return raw
    .normalize("NFKC")
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, QUESTIONNAIRE_LIMITS.id);
}

const clean = (s: string | undefined) => (s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();

/**
 * A table (first row the header) into question rows. Blank rows are skipped;
 * a row with a section and no question starts a section that the following
 * rows inherit. Rows past the limits, duplicate ids, unknown answer types and
 * malformed `when` expressions are problems: a review is imported whole or
 * not at all, so the caller refuses a table with any.
 */
// Problems name the row and the column, never a cell's value: they reach agents as a tool's error, and the cells
// are the customer's words (ADR 0078 decision 8; `review_import` declares its output trusted).
export function rowsFromTable(table: readonly (readonly string[])[]): { rows: QuestionRow[]; problems: ImportProblem[] } {
  const problems: ImportProblem[] = [];
  const header = table[0];
  if (!header) return { rows: [], problems: [{ row: 1, message: "the file is empty" }] };
  const at: Partial<Record<Column, number>> = {};
  header.forEach((h, i) => {
    const name = headerName(h);
    for (const col of Object.keys(HEADERS) as Column[]) if (at[col] === undefined && HEADERS[col].includes(name)) at[col] = i;
  });
  if (at.text === undefined) return { rows: [], problems: [{ row: 1, message: `no question column: name one of ${HEADERS.text.join(", ")}` }] };

  const rows: QuestionRow[] = [];
  const seen = new Set<string>();
  let section = "";
  for (let r = 1; r < table.length; r++) {
    const cells = table[r]!;
    const get = (c: Column) => (at[c] === undefined ? "" : clean(cells[at[c]!]));
    const sourceRow = r + 1;
    if (cells.every((c) => clean(c) === "")) continue;
    const text = get("text");
    if (at.section !== undefined && get("section") !== "") section = get("section");
    if (text === "") continue;
    if (rows.length >= QUESTIONNAIRE_LIMITS.rows) {
      problems.push({ row: sourceRow, message: `more than ${QUESTIONNAIRE_LIMITS.rows} questions` });
      break;
    }
    if (text.length > QUESTIONNAIRE_LIMITS.text) {
      problems.push({ row: sourceRow, message: `the question is longer than ${QUESTIONNAIRE_LIMITS.text} characters` });
      continue;
    }
    const id = normalizeRowId(get("id")) || `r${sourceRow}`;
    if (seen.has(id)) {
      problems.push({ row: sourceRow, message: "its id is used by an earlier row" });
      continue;
    }
    seen.add(id);
    const answerType = normalizeAnswerType(get("answerType"));
    if (!answerType) {
      problems.push({ row: sourceRow, message: "the answer type is not one of yes/no, text, choice or evidence" });
      continue;
    }
    const row: Record<string, unknown> = { id, section: section.slice(0, QUESTIONNAIRE_LIMITS.section), text, answerType, sourceRow };
    if (answerType === "choice") {
      const options = [...new Set(get("options").split(/[|;\n]/).map(clean).filter(Boolean))];
      if (options.length < 2) {
        problems.push({ row: sourceRow, message: "a choice question needs at least two options (separated by | or ;)" });
        continue;
      }
      row.options = options;
    }
    const when = get("when");
    if (when !== "") {
      const parsed = parseWhen(when);
      if (!parsed.ok) {
        problems.push({ row: sourceRow, message: `when: ${parsed.message}` });
        continue;
      }
      row.when = parsed.expr;
    }
    const checked = QuestionRow.safeParse(row);
    if (!checked.success) {
      problems.push({ row: sourceRow, message: [...new Set(checked.error.issues.map((i) => `${i.path.join(".") || "row"}: not valid`))].join("; ") });
      continue;
    }
    rows.push(checked.data);
  }
  if (!rows.length && !problems.length) problems.push({ row: 2, message: "no questions" });
  return { rows, problems };
}

/** A `when` cell: JSON in the expression language, reading only `answers.<row id>`. */
export function parseWhen(cell: string): { ok: true; expr: Expr } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(cell);
  } catch {
    return { ok: false, message: "not JSON" };
  }
  const e = exprSchema.safeParse(raw);
  if (!e.success) return { ok: false, message: "not an expression" };
  if (exprDepth(e.data) > MAX_EXPR_DEPTH) return { ok: false, message: "nested too deeply" };
  for (const p of exprPaths(e.data)) if (!/^answers\.[A-Za-z0-9_]+$/.test(p)) return { ok: false, message: "reads something other than answers.<row id>" };
  return { ok: true, expr: e.data };
}

// ---- applicability ---------------------------------------------------------------------

/** An approved answer as `when` reads it: `yes` or `no` for a yes/no question, else the text. */
export function answerValue(answerType: AnswerType, text: string): string {
  if (answerType === "yes_no") {
    const first = normalizeText(text).split(" ")[0];
    if (first === "yes" || first === "no") return first;
  }
  return text.trim();
}

/** Whether a row applies, given the approved answers so far (by row id). A row with no `when` always applies. */
export function applies(row: Pick<QuestionRow, "when">, answers: Readonly<Record<string, string>>): boolean {
  return row.when ? evaluate(row.when, { answers }) : true;
}

/** Whether `text` is an acceptable answer to a row of this type (yes/no starts with yes or no; a choice is one of the options). */
export function fitsType(row: Pick<QuestionRow, "answerType" | "options">, text: string): boolean {
  if (row.answerType === "yes_no") {
    const v = answerValue("yes_no", text);
    return v === "yes" || v === "no";
  }
  if (row.answerType === "choice") {
    const t = normalizeText(text);
    return (row.options ?? []).some((o) => t === normalizeText(o) || t.startsWith(`${normalizeText(o)} `));
  }
  return text.trim().length > 0;
}

// ---- the matcher -----------------------------------------------------------------------

/** Words that carry no meaning for matching. Kept short on purpose: a security question turns on its nouns. */
const STOPWORDS = new Set(
  "a an and are as at be by can could do does for from has have how if in is it its of on or our please provide should that the their there this to was we what when where which who will with you your".split(" "),
);

/** Text for comparison: NFKC, lower case, every run of non-letters and non-digits one space. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The words that matter, each once, in order. */
export function contentWords(s: string): string[] {
  return [...new Set(normalizeText(s).split(" ").filter((w) => w.length > 1 && !STOPWORDS.has(w)))];
}

export interface LibraryAnswer {
  answerId: string;
  version: number;
  questionNorm: string;
  sectionNorm: string;
  answerType: AnswerType;
}

export interface Match {
  answerId: string;
  version: number;
  /** In thousandths: 1000 is the same question. */
  score: number;
}

/** The score a library answer needs to be offered as a draft. */
export const MATCH_THRESHOLD = 750;
/** Added when the sections agree (never past 1000). */
const SECTION_BONUS = 50;

/** How alike a question is to a library answer's question, in thousandths. */
export function similarity(question: { textNorm: string; sectionNorm: string }, a: Pick<LibraryAnswer, "questionNorm" | "sectionNorm">): number {
  if (question.textNorm === a.questionNorm && question.textNorm !== "") return 1000;
  const q = new Set(contentWords(question.textNorm));
  const l = new Set(contentWords(a.questionNorm));
  if (!q.size || !l.size) return 0;
  let both = 0;
  for (const w of q) if (l.has(w)) both++;
  const jaccard = Math.floor((both * 1000) / (q.size + l.size - both));
  const bonus = question.sectionNorm !== "" && question.sectionNorm === a.sectionNorm ? SECTION_BONUS : 0;
  return Math.min(999, jaccard + bonus);
}

/**
 * The best approved answer for a question, or null. Only answers of the same
 * answer type are considered; the highest score at or above the threshold
 * wins, ties to the smaller answer id, so the result never depends on the
 * library's order.
 */
export function matchQuestion(row: Pick<QuestionRow, "text" | "section" | "answerType">, library: readonly LibraryAnswer[]): Match | null {
  const question = { textNorm: normalizeText(row.text), sectionNorm: normalizeText(row.section) };
  let best: Match | null = null;
  for (const a of library) {
    if (a.answerType !== row.answerType) continue;
    const score = similarity(question, a);
    if (score < MATCH_THRESHOLD) continue;
    if (!best || score > best.score || (score === best.score && a.answerId < best.answerId)) best = { answerId: a.answerId, version: a.version, score };
  }
  return best;
}
