export type FieldKind = "text" | "number" | "boolean" | "formula" | "choice";
export type PartField = {
  id: string;
  group: string;
  label: string;
  value: string;
  kind: FieldKind;
  max?: number;
  multiline?: boolean;
  choices?: { value: string; label: string }[];
  required?: boolean;
};
export interface FieldModel {
  title: string;
  guidance: string;
  fields: PartField[];
  build: (changes: Map<string, string>, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
  close: () => void;
}

export function validField(field: PartField, value: string) {
  if (field.required && !value.trim()) return false;
  if (field.kind === "formula") return false;
  if (field.kind === "boolean") return value === "1" || value === "0";
  if (field.kind === "number")
    return (
      /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) &&
      Number.isFinite(Number(value)) &&
      value
        .replace(/[eE].*$/, "")
        .replace(/^[-0.]*/, "")
        .replace(".", "").length <= 15
    );
  if (field.kind === "choice") return !!field.choices?.some((c) => c.value === value);
  return (
    (field.multiline || !/[\r\n]/.test(value)) &&
    value.length <= (field.max ?? 32767) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(value)
  );
}
