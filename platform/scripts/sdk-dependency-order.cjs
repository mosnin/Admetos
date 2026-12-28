// Passed only to pnpm pack. pnpm 10 resolves workspace ranges concurrently.
// Keep the usual external-first layout, irrespective of filesystem order.
// Do not sort exports, whose condition order has meaning to Node.
"use strict";

function beforePacking(pkg) {
  const entries = Object.entries(pkg.dependencies);
  entries.sort(([a], [b]) =>
    Number(a.startsWith("@admetos/")) - Number(b.startsWith("@admetos/")) ||
    (a < b ? -1 : a > b ? 1 : 0)
  );
  return { ...pkg, dependencies: Object.fromEntries(entries) };
}

module.exports = { hooks: { beforePacking } };
