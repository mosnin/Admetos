// This module is compiled into the read-only iframe. It never grants a
// capability. The caller already checked each schema, name, guard and state.
// Only a fixed label leaves this validator. No amount or issuer field does.
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value: object, count: number) => Object.keys(value).length === count;

export function ticketStatus(data: Record<string, unknown>, listed: string[], width: number) {
  const { readCheck, complete, fits, groupUnavailable, budget } = data;
  if (!Array.isArray(data.reads) || data.reads.length !== width ||
      !Number.isSafeInteger(width) || listed.length > width || complete !== (listed.length === width) ||
      typeof fits !== "boolean" || (!complete && fits)) return;
  if (readCheck === 4) {
    if (width < 7 || width > 12 || !keys(data, 5)) return;
    const { mode } = data;
    if (mode === "no_ticket_limit") return fits ? undefined : complete ? "needsLimit" : "missing";
    if (mode !== "shared" && mode !== "per_tool") return;
    return !complete ? "missing" : fits ? "covered" : "cannotCover";
  }
  if (readCheck !== 3 || width < 1 || width > 6 || !object(budget) ||
      !keys(data, groupUnavailable === true ? 6 : 5)) return;
  const { mode, requiredGroup, available, spent } = budget;
  if (groupUnavailable !== undefined &&
      (groupUnavailable !== true || !complete || mode !== "per_tool" || typeof requiredGroup !== "number")) return;
  switch (mode) {
    case "no_ticket_limit":
      if (keys(budget, 1) && fits === complete) return complete ? "unmetered" : "missing";
      return;
    case "shared":
      if (!keys(budget, 2) || typeof available !== "number" || !Number.isInteger(available) ||
          available < 0 || available > listed.length || fits !== (complete && available === width)) return;
      return !complete ? "missing" : fits ? "covered" : "short";
    case "per_tool": {
      if (!keys(budget, requiredGroup === undefined ? 2 : 3) || !Array.isArray(spent) || spent.length > listed.length) return;
      if (requiredGroup !== undefined && (requiredGroup === "incomplete" ? listed.length >= 3 :
          (requiredGroup !== 2 && requiredGroup !== 3) || requiredGroup !== listed.length)) return;
      let last = -1;
      for (const name of spent) {
        const index = listed.indexOf(name);
        if (index <= last) return;
        last = index;
      }
      if (fits !== (complete && !groupUnavailable && requiredGroup !== "incomplete" && spent.length === 0)) return;
      return !complete ? "missing" : groupUnavailable ? "noRoute" : requiredGroup === "incomplete" ? "partialGroup" :
        !fits ? "spent" : requiredGroup ? "together" : "covered";
    }
  }
}
