import { describe, expect, it } from "vitest";
import {
  applies,
  fitsType,
  matchQuestion,
  MATCH_THRESHOLD,
  normalizeAnswerType,
  normalizeText,
  parseCsv,
  parseWhen,
  QUESTIONNAIRE_LIMITS,
  rowsFromTable,
  similarity,
  type LibraryAnswer,
} from "../src/core/questionnaire.js";
import { looksLikeZip, readXlsxTable, XlsxError } from "../src/xlsx.js";
import { workbook, zip } from "./zip-kit.js";

/**
 * The questionnaire import (ADR 0078 decision 16): CSV and XLSX into the
 * narrow row shape, refused whole on any problem; and the deterministic
 * matcher, whose answer never depends on the library's order.
 */

describe("CSV", () => {
  it("reads RFC 4180: quotes, doubled quotes, line breaks in a cell, CRLF, a byte-order mark", () => {
    const t = parseCsv('\ufeffid,question\r\n1,"Do you, encrypt ""data""?"\r\n2,"two\nlines"\n');
    expect(t).toEqual([
      ["id", "question"],
      ["1", 'Do you, encrypt "data"?'],
      ["2", "two\nlines"],
    ]);
  });

  it("keeps a formula-looking cell as text", () => {
    expect(parseCsv("question\n=HYPERLINK(1)\n")[1]).toEqual(["=HYPERLINK(1)"]);
  });
});

describe("rows from a table", () => {
  it("maps header aliases, carries sections forward, normalises ids and defaults the type to text", () => {
    const { rows, problems } = rowsFromTable([
      ["Ref", "Category", "Question Text", "Answer Type", "Choices"],
      ["", "Encryption", "", "", ""],
      ["1.1", "", "Is data encrypted at rest?", "Yes/No", ""],
      ["1.2", "", "Which cipher?", "dropdown", "AES-256|ChaCha20"],
      ["", "", "Describe key rotation", "", ""],
    ]);
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { id: "1_1", section: "Encryption", text: "Is data encrypted at rest?", answerType: "yes_no", sourceRow: 3 },
      { id: "1_2", section: "Encryption", text: "Which cipher?", answerType: "choice", options: ["AES-256", "ChaCha20"], sourceRow: 4 },
      { id: "r5", section: "Encryption", text: "Describe key rotation", answerType: "text", sourceRow: 5 },
    ]);
  });

  it("names every problem by row: duplicate ids, unknown types, a choice without options, a bad when", () => {
    const { problems } = rowsFromTable([
      ["id", "question", "type", "options", "when"],
      ["a", "One?", "yes/no", "", ""],
      ["a", "Two?", "yes/no", "", ""],
      ["b", "Three?", "hieroglyph", "", ""],
      ["c", "Four?", "choice", "only", ""],
      ["d", "Five?", "text", "", "{not json"],
      ["e", "Six?", "text", "", '{"op":"eq","path":"env.SECRET","value":"x"}'],
    ]);
    expect(problems.map((p) => p.row)).toEqual([3, 4, 5, 6, 7]);
    expect(problems[0]!.message).toContain("used by an earlier row");
    // A problem names the row and the column, never the cell: the customer's words never reach an agent as an error.
    for (const p of problems) expect(p.message).not.toMatch(/hieroglyph|env\.SECRET|{not json/);
  });

  it("needs a question column, and at least one question", () => {
    expect(rowsFromTable([["id", "notes"]]).problems[0]!.message).toContain("no question column");
    expect(rowsFromTable([["question"]]).problems[0]!.message).toBe("no questions");
    expect(rowsFromTable([]).problems[0]!.message).toBe("the file is empty");
  });

  it("holds to the limits: rows and question length", () => {
    const many = [["question"], ...Array.from({ length: QUESTIONNAIRE_LIMITS.rows + 1 }, (_, i) => [`Q${i}?`])];
    expect(rowsFromTable(many).problems.some((p) => p.message.includes(`more than ${QUESTIONNAIRE_LIMITS.rows}`))).toBe(true);
    expect(rowsFromTable([["question"], ["x".repeat(QUESTIONNAIRE_LIMITS.text + 1)]]).problems[0]!.message).toContain("longer than");
  });

  it("knows the answer types people write", () => {
    expect(["Yes/No", "boolean", "Free text", "", "Multiple choice", "Evidence"].map(normalizeAnswerType)).toEqual(["yes_no", "yes_no", "text", "text", "choice", "evidence_ref"]);
    expect(normalizeAnswerType("rating")).toBeNull();
  });
});

describe("applicability and answer types", () => {
  it("a when reads only answers.<row id>, and decides from approved answers", () => {
    const when = parseWhen('{"op":"eq","path":"answers.q1","value":"yes"}');
    expect(when.ok).toBe(true);
    if (!when.ok) return;
    expect(applies({ when: when.expr }, { q1: "yes" })).toBe(true);
    expect(applies({ when: when.expr }, { q1: "no" })).toBe(false);
    expect(applies({}, {})).toBe(true);
    expect(parseWhen('{"op":"eq","path":"viewer.email","value":"x"}')).toMatchObject({ ok: false });
  });

  it("a yes/no answer starts with yes or no; a choice is one of the options", () => {
    expect(fitsType({ answerType: "yes_no" }, "Yes, with AES-256")).toBe(true);
    expect(fitsType({ answerType: "yes_no" }, "We do")).toBe(false);
    expect(fitsType({ answerType: "choice", options: ["AES-256", "ChaCha20"] }, "aes 256")).toBe(true);
    expect(fitsType({ answerType: "choice", options: ["AES-256", "ChaCha20"] }, "DES")).toBe(false);
    expect(fitsType({ answerType: "text" }, "  ")).toBe(false);
  });
});

describe("the matcher (deterministic)", () => {
  const lib = (id: string, q: string, section = "", answerType: LibraryAnswer["answerType"] = "yes_no"): LibraryAnswer => ({ answerId: id, version: 1, questionNorm: normalizeText(q), sectionNorm: normalizeText(section), answerType });

  it("the same question scores 1000; unrelated ones fall below the threshold", () => {
    expect(similarity({ textNorm: normalizeText("Is data encrypted at rest?"), sectionNorm: "" }, lib("a", "is DATA encrypted at rest"))).toBe(1000);
    expect(similarity({ textNorm: normalizeText("Do you run background checks?"), sectionNorm: "" }, lib("a", "Is data encrypted at rest?"))).toBeLessThan(MATCH_THRESHOLD);
  });

  it("only offers an answer of the same type, at or above the threshold", () => {
    const row = { text: "Is customer data encrypted at rest?", section: "Encryption", answerType: "yes_no" as const };
    expect(matchQuestion(row, [lib("ans_b", "Is customer data encrypted at rest?", "", "text")])).toBeNull();
    expect(matchQuestion(row, [lib("ans_b", "Is customer data encrypted at rest?")])).toEqual({ answerId: "ans_b", version: 1, score: 1000 });
    expect(matchQuestion(row, [lib("ans_c", "Do you have a pen test?")])).toBeNull();
  });

  it("answers the same whatever the library's order, ties to the smaller id", () => {
    const row = { text: "Is customer data encrypted at rest?", section: "Encryption", answerType: "yes_no" as const };
    const entries = [lib("ans_z", "Is customer data encrypted at rest?"), lib("ans_a", "Is customer data encrypted at rest?"), lib("ans_m", "customer data encrypted rest", "Encryption")];
    const first = matchQuestion(row, entries);
    expect(first?.answerId).toBe("ans_a");
    for (let i = 0; i < 6; i++) {
      const shuffled = [...entries].sort(() => (i % 2 ? 1 : -1));
      expect(matchQuestion(row, i % 3 ? shuffled : [...entries].reverse())).toEqual(first);
    }
  });
});

describe("XLSX (no dependency)", () => {
  it("reads the workbook's first sheet through its relationship, shared strings deflated, numbers inline", async () => {
    const bytes = await workbook([
      ["id", "section", "question", "type"],
      [1, "Access", "Do you enforce MFA & SSO?", "yes/no"],
      [2, "", "Describe <offboarding>", "text"],
    ]);
    expect(looksLikeZip(bytes)).toBe(true);
    const table = await readXlsxTable(bytes);
    expect(table).toEqual([
      ["id", "section", "question", "type"],
      ["1", "Access", "Do you enforce MFA & SSO?", "yes/no"],
      ["2", "", "Describe <offboarding>", "text"],
    ]);
    const { rows, problems } = rowsFromTable(table);
    expect(problems).toEqual([]);
    expect(rows.map((r) => [r.id, r.section, r.answerType])).toEqual([
      ["1", "Access", "yes_no"],
      ["2", "Access", "text"],
    ]);
  });

  it("refuses what is not a workbook, without throwing anything but XlsxError", async () => {
    await expect(readXlsxTable(new TextEncoder().encode("id,question\n"))).rejects.toBeInstanceOf(XlsxError);
    await expect(readXlsxTable(await zip({ "hello.txt": "hi" }))).rejects.toBeInstanceOf(XlsxError);
    const cut = await workbook([["question"], ["Q?"]]);
    await expect(readXlsxTable(cut.subarray(0, cut.length - 30))).rejects.toBeInstanceOf(XlsxError);
  });
});
