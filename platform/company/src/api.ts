import {
  newest,
  type Agent,
  type Run,
  type Example,
  type Cloud,
  type Provider,
} from "./model";
declare global {
  interface Window {
    companyExample?: Example;
  }
}
export const example = document.querySelector("script[data-company-preview]")
  ? window.companyExample
  : undefined;
export const root = document.querySelector<HTMLScriptElement>(
  'script[src$="company.js"]',
)!.src;
const slug = new URLSearchParams(location.search).get("org");
export let org = encodeURIComponent(slug || "");
export async function request(path: string, body?: unknown) {
  const res = await fetch(path, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(18000),
    ...(body
      ? {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }
      : {}),
  });
  if (!res.ok) throw Error(String(res.status));
  return res.json();
}
export const agents: Provider = (c) =>
  example ? example.agents(c) : request("/company/" + org + "/agents", c);
export const integrations: Provider = (c) =>
  example
    ? example.integrations(c)
    : request("/company/" + org + "/integrations", c);
export async function turns(id: string): Promise<Run[]> {
  const result = (await agents({ op: "turns", id })) as { turns: Run[] };
  return result.turns.map((r) => ({ ...r, agent: id }));
}
export async function load(): Promise<Cloud> {
  if (example) return example.load(slug || "");
  const c: Cloud = await request("/company/state" + (org ? "?org=" + org : ""));
  if (!c.workspace || (org && c.workspace.slug !== decodeURIComponent(org)))
    throw Error("403");
  org = encodeURIComponent(c.workspace.slug);
  c.runs = [];
  c.residents = [];
  if (!c.sources.runtime) return c;
  try {
    c.residents = (
      (await agents({ op: "list" })) as { residents: Agent[] }
    ).residents;
  } catch {
    c.incomplete = true;
    return c;
  }
  // Bound initial work to visible agents. Each inspector can fetch an older agent independently.
  const recent = [...c.residents].sort((a, b) =>
    (b.lastActiveAt || "").localeCompare(a.lastActiveAt || ""),
  );
  const pending = recent
    .filter((a) => a.lastActiveAt || a.running)
    .slice(0, 12);
  c.incomplete =
    recent.filter((a) => a.lastActiveAt || a.running).length > pending.length;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (pending.length) {
        const a = pending.shift()!;
        try {
          const rows = await turns(a.id);
          if (rows.length >= 100) c.incomplete = true;
          c.runs.push(...rows);
        } catch {
          c.incomplete = true;
        }
      }
    }),
  );
  c.runs.sort(newest);
  return c;
}
export function issue(e: unknown) {
  const code = (e as Error).message;
  return (
    (
      {
        "401": "Sign in again to continue.",
        "403": "You don’t have access to this workspace or action.",
        "409": "This item changed. Refresh before trying again.",
        "400": "The agent service rejected these settings.",
        "429": "Too many requests. Try again in a minute.",
        limit: "Run blocked. Check the agent’s limits and wallet balance.",
        "no-agent": "No active agent can run on this event.",
      } as Record<string, string>
    )[code] ||
    "Couldn’t verify the result. Refresh to check before trying again."
  );
}
