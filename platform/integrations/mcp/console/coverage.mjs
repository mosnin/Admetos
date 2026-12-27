// Each selected row came from this build's precomputed audience. Compute
// the reach of the combined OAuth scope set across *all* reviewed products.
// This describes matching declarations, never a live grant or a decision.
export function readCoverage(tools, audience, rows) {
  const chosen = new Set(rows.map(row => row.name));
  const scopes = new Set(rows.flatMap(row => row.scopes));
  const others = tools.filter(t => t.audiences.includes(audience) && !chosen.has(t.name) &&
    t.scopes.every(scope => scopes.has(scope)));
  // Put non-read effects first without changing the catalog.
  const actions = others.filter(t => t.effect !== "read");
  return { others: [...actions, ...others.filter(t => t.effect === "read")], actions: actions.length };
}
