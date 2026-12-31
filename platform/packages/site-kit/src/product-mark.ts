// Small-format product identities. Brand artwork stays separate from the Orbit controls.
// Unknown integrations use the neutral application symbol, never markup from a registry.
const marks = new Map<string,[string,string,string]>([
  ["operate", ["#c6f432", "#12200d", "M3 3h8v2H5v6H3zm10 0h8v8h-2V5h-6zM3 13h2v6h6v2H3zm16 0h2v8h-8v-2h6z"]],
  ["scalar", ["#e6f5ff", "#009bfa", "M5 2h7.5L21 22h-4.5L12 11.4 7.5 22H3l6.85-15.3L9.2 5H5z"]],
  ["symbolic", ["#222", "#fff", "M5 4h14a1 1 0 0 1 1 1v4H10l5.5 5.8H8.7L4 10V5zm3.5 5.9h6.8L20 15v4l-1 1H4v-5h10z"]],
  ["stored", ["#f3efe6", "#231f16", "m12 1 10 5v5l-4-2V8l-6-3L6 8v1l16 7v2l-10 5L2 18v-5l4 2v1l6 3 6-3L2 9V6z"]],
  ["cadre", ["#f4f4f4", "#141414", "M11 3h9a1.5 1.5 0 0 1 0 3h-9a1.5 1.5 0 0 1 0-3M7 7h10a1.5 1.5 0 0 1 0 3H7a1.5 1.5 0 0 1 0-3M4 11h10a1.5 1.5 0 0 1 0 3H4a1.5 1.5 0 0 1 0-3M7 15h10a1.5 1.5 0 0 1 0 3H7a1.5 1.5 0 0 1 0-3m4 4h9a1.5 1.5 0 0 1 0 3h-9a1.5 1.5 0 0 1 0-3"]],
  ["marketer", ["#fff0ef", "#ed3140", "M1 18v-6a6.25 6.25 0 0 1 11-4 6.25 6.25 0 0 1 11 4v6h-3v-6a3.2 3.2 0 0 0-6.4 0v3a1.6 1.6 0 0 1-3.2 0v-3A3.2 3.2 0 0 0 4 12v6z"]],
  ["clusters", ["#ffd400", "#151515", "M10 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0m10 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0M10 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0m10 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0"]],
  ["podium", ["#e2efff", "#1267dc", "M2 11h5v10H2zm7-8h6v18H9zm8 12h5v6h-5z"]],
  ["govern", ["#27272a", "#fff", "m12 2 9 3v6c0 6-5 10-9 11-4-1-9-5-9-11V5zm-2 14 8-8-1.5-1.5L10 13l-3-3-1.5 1.5z"]],
  ["pipes", ["#dcf8ec", "#0f766e", "M2 2h5v15h10v5H2zm8 0h5v7h7v5H10z"]],
  ["orbit", ["#ede9fe", "#6d41c4", "M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6M2 19C-1 15 16-1 21 4 26 10 6 25 2 19m2-1C7 21 22 8 20 6 17 3 2 16 4 18"]],
  ["companyos", ["#161b2e", "#88dbea", "M20 3H4v13h10v-4H8V7h12zm-4 6H10v2h6v6H7v4h13V9z"]],
  ["tellme", ["#ffe9f3", "#b71d75", "M2 4h20v14H12l-6 4v-4H2zm4 5v3h12V9z"]],
  ["glove", ["#e8f4ff", "#2162b0", "M6 13V6a1.5 1.5 0 1 1 3 0v5h1V3a1.5 1.5 0 1 1 3 0v8h1V5a1.5 1.5 0 1 1 3 0v6h1V8a1.5 1.5 0 1 1 3 0v7a7 7 0 0 1-7 7h-2q-4 0-7-5l-3-5q0-3 4 1"]],
  ["overkill", ["#fff2db", "#d35f07", "M14 1 2 14h8l-1 9 13-14h-9z"]],
  ["poggle", ["#edefec", "#25382c", "M12 2 22 12 12 22 2 12zm0 5-5 5 5 5 5-5z"]],
  ["sulphur", ["#fff7c7", "#594200", "m12 2 10 18H2zM12 9l-4 8h8z"]],
]);
const fallback:[string,string,string] = ["#ebedf0","#485264","M3 3h8v8H3zm10 0h8v8h-8zM3 13h8v8H3zm10 0h8v8h-8z"];
export const productSymbol = (id:string) => marks.get(id);
export function productMark(id:string) {
  const [fill,ink,path] = productSymbol(id) ?? fallback;
  return `<svg class="product-mark" aria-hidden="true" width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" rx="11" fill="${fill}"/><path transform="translate(8 8)" fill="${ink}" fill-rule="evenodd" d="${path}"/></svg>`;
}
