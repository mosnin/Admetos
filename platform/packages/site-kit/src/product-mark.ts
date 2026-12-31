import symbols from "../product-marks.json";

// Small-format product identities. Brand artwork stays separate from the Orbit controls.
// Unknown integrations use the neutral application symbol, never markup from a registry.
const marks = new Map(Object.entries(symbols));
const fallback:[string,string,string] = ["#ebedf0","#485264","M3 3h8v8H3zm10 0h8v8h-8zM3 13h8v8H3zm10 0h8v8h-8z"];
export const productSymbol = (id:string) => marks.get(id) as [string,string,string] | undefined;
export function productMark(id:string) {
  const [fill,ink,path] = productSymbol(id) ?? fallback;
  return `<svg class="product-mark" aria-hidden="true" width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="11" fill="${fill}"/><path transform="translate(8 8)" fill="${ink}" fill-rule="evenodd" d="${path}"/></svg>`;
}
