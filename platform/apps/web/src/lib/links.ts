// URN deep links (ADR 0015, 0050). Every record has one name, urn:admetos:<app>:<kind>:<id>. A record the
// app itself shows (an approval, an agent, a mandate, a connection, a card, a file, a member) opens in the
// app; anything else opens in its product through Accounts' resolver (/l/<urn>), which redirects to the URL
// the product's manifest declares. So a notification, a product or another person can link to /l/<urn> on
// the app's origin and land on the right screen, signed in, in the right workspace.

/** Same pattern as OBJECT_URN_PATTERN in @admetos/contracts (a test keeps them equal; the app does not ship zod). */
export const URN_PATTERN = /^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$/;

export const ISSUER = "https://accounts.admetos.org";

export type Destination = { kind: "app"; path: string } | { kind: "product"; href: string } | { kind: "invalid" };

export function parseUrn(urn: string): { app: string; kind: string; id: string } | null {
  const m = URN_PATTERN.exec(urn);
  return m ? { app: m[1]!, kind: m[2]!, id: m[3]! } : null;
}

const q = encodeURIComponent;

export function destinationFor(urn: string, issuer: string = ISSUER): Destination {
  const p = parseUrn(urn);
  if (!p) return { kind: "invalid" };
  const { app, kind, id } = p;
  if (kind === "call_approval" && (app === "govern" || app === "mcp")) return { kind: "app", path: `/governance?approval=${q(id)}` };
  if (kind === "mandate" && app === "govern") return { kind: "app", path: `/governance/mandates?mandate=${q(id)}` };
  if (kind === "agent" && (app === "govern" || app === "accounts" || app === "agents")) return { kind: "app", path: `/agents/${q(id)}` };
  if (app === "connections" && kind === "connection") return { kind: "app", path: `/connections?connection=${q(id)}` };
  if (app === "cards" && kind === "card") return { kind: "app", path: `/billing?card=${q(id)}` };
  if (app === "drive" && kind === "folder") return { kind: "app", path: `/drive?folder=${q(id)}` };
  if (app === "drive") return { kind: "app", path: `/drive?item=${q(urn)}` };
  if (app === "accounts" && (kind === "person" || kind === "team" || kind === "organization")) return { kind: "app", path: `/org?${kind}=${q(id)}` };
  return { kind: "product", href: `${issuer}/l/${q(urn)}` };
}

/** Same-origin paths only, for `return_to` after sign-in: never an absolute URL, never `//host`. */
export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  try {
    const u = new URL(raw, "https://app.invalid");
    return u.origin === "https://app.invalid" ? `${u.pathname}${u.search}${u.hash}` : "/";
  } catch {
    return "/";
  }
}

/**
 * The Accounts surfaces that own a job end to end (approvals queue, wallet, cards, audit, members,
 * connections). The app summarises and links; it never rebuilds them (ADR 0050, decision 9).
 */
export type AccountsSurface = "approvals" | "billing" | "cards" | "audit" | "members" | "connections" | "account" | "autonomy" | "apps" | "activity";
export function accountsUrl(ws: { slug: string; personal: boolean }, surface: AccountsSurface, issuer: string = ISSUER): string {
  const org = `${issuer}/orgs/${encodeURIComponent(ws.slug)}`;
  switch (surface) {
    case "account":
      return `${issuer}/`;
    case "members":
      return org;
    case "apps":
      return org + "#apps";
    case "billing":
      return `${org}/wallet`;
    case "cards":
      return ws.personal ? `${issuer}/cards` : `${org}/cards`;
    default:
      return `${org}/${surface}`;
  }
}
