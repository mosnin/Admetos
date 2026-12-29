import * as v from "valibot";

// Only JSON objects participate in native documents. Reject unknown keys,
// including those that a record decoder might otherwise skip.
export function dataObject(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === Object.prototype || prototype === null;
}
export function fields<const Shape extends v.ObjectEntries>(shape: Shape) {
  return v.pipe(
    v.custom<Record<string, unknown>>((input) => dataObject(input) && Object.keys(input).every((k) => Object.hasOwn(shape, k))),
    v.strictObject(shape),
  );
}
export const whole = (min: number, max: number) => v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
export const xmlText = (max: number) =>
  v.pipe(
    v.string(),
    v.maxLength(max),
    v.check((text) => !/[\x00-\x08\x0b-\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]/u.test(text)),
  );
export const colorHex = v.pipe(v.string(), v.regex(/^#[\da-f]{6}$/i));
export function boundedList<Item extends v.GenericSchema>(item: Item, max: number, min = 0) {
  // Check the size before visiting elements of an untrusted array.
  return v.pipe(
    v.custom<unknown[]>((a) => Array.isArray(a) && a.length >= min && a.length <= max),
    v.array(item),
  );
}
