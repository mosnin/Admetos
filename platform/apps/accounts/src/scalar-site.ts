import { ADMETOS_ISSUER } from "@admetos/contracts";

export const production = "https://www.tryscalar.xyz";
export const preview = "https://scalar-sales-preview.vercel.app";
export const scalarPath = "/operator/scalar";
export type ScalarSite = typeof production | typeof preview;

// Workspace hints only go to a fixed Scalar site. No client, form or URL
// can choose the destination. A dedicated preview issuer must opt in on
// both sides. Check it using Scalar's deployment constraints.
export function scalarSite(issuer: string, pin?: string): ScalarSite | undefined {
  if (pin === undefined) {
    return [ADMETOS_ISSUER, "https://admetos.si", "https://accounts.admetos.si"].includes(issuer)
      ? production : undefined;
  }
  if (!pin || issuer !== pin || issuer === preview) return;
  try {
    const url = new URL(issuer);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.origin !== issuer || url.port ||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || /^[\d.]+$/.test(host) ||
        /(^|\.)(admetos\.(org|si)|tryscalar\.xyz)$/.test(host) ||
        /^admetos-(?:accounts|events|billing|research|mcp)\.mosninco\.workers\.dev$/.test(host)) return;
    return preview;
  } catch {
    return;
  }
}

// The two sites share one application ID. The Accounts operator must
// never switch one to the other's client, including via a manual review.
export function scalarMismatch(site: ScalarSite | undefined, json: unknown, current?: string) {
  if (!json || typeof json !== "object") return false;
  const { id, homepage } = json as { id?: unknown; homepage?: unknown };
  if (id !== "scalar" || typeof homepage !== "string") return false;
  let destination: string;
  try { destination = new URL(homepage).origin; } catch { return true; }
  if (destination === preview || destination === production || current === preview || current === production) {
    return !site || site !== homepage || (!!current && current !== site);
  }
  return false;
}
