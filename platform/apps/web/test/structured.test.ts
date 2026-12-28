import { expect, it } from "vitest";
import { validField, type PartField } from "../src/pages/files/structured";
const base: PartField = { id: "1", group: "First", label: "Cell", value: "", kind: "number" };
it("keeps formula cells read-only and checks numeric precision without evaluating expressions", () => {
  for (const value of ["=1+3", "1000000000000001", "Infinity", "3.5e888", "0.1,0", ""]) expect(validField(base, value)).toBe(false);
  for (const value of ["12", "-3.2", "1.728E-5", "0.00000123"]) expect(validField(base, value)).toBe(true);
  expect(validField({ ...base, kind: "formula" }, "=SUM(A2:A4)")).toBe(false);
});
it("bounds text, preserves literal characters and restricts choices", () => {
  const f = { ...base, kind: "text" as const, max: 60 };
  expect(validField(f, "<example> = 5 & $1.25")).toBe(true);
  expect(validField(f, "a\u0000b")).toBe(false);
  expect(validField(f, "a\nb")).toBe(false);
  expect(validField({ ...f, multiline: true }, "a\nb")).toBe(true);
  expect(validField({ ...f, max: 1 }, "ab")).toBe(false);
  const choose = { ...base, kind: "choice" as const, choices: [{ label: "Day", value: "Mon" }] };
  expect(validField(choose, "Mon")).toBe(true);
  expect(validField(choose, "Tue")).toBe(false);
});
