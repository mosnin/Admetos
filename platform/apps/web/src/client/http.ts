// The http adapter: the browser talks only to its own origin (/api, the app's Worker). The Worker holds
// the person's tokens server side and calls the platform (ADR 0050); no token, vendor SDK or platform
// origin reaches this code. Responses are already in the app's shapes (types.ts).
import { type AdmetosClient, ClientError, type ClientErrorCode, SURFACES, type Surface } from "./port";

const STATUS: Record<number, ClientErrorCode> = { 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict" };

export async function api<T>(path: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<T> {
  let res: Response;
  try {
    res = await fetcher(path, { credentials: "same-origin", ...init, headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers } });
  } catch {
    throw new ClientError("offline");
  }
  if (res.ok) return (await res.json()) as T;
  if (res.status === 501) {
    const body = (await res.json().catch(() => ({}))) as { waitingOn?: string };
    throw new ClientError("pending", body.waitingOn);
  }
  throw new ClientError(STATUS[res.status] ?? "unavailable");
}

export function httpClient(fetcher: typeof fetch = fetch): AdmetosClient {
  const pending = (name: Surface) => () => Promise.reject(new ClientError("pending", SURFACES[name].source));
  const get = <T>(path: string) => api<T>(path, {}, fetcher);
  const post = <T>(path: string, body: unknown, key?: string) => api<T>(path, { method: "POST", body: JSON.stringify(body), headers: key ? { "idempotency-key": key } : {} }, fetcher);
  const q = (params: Record<string, string | undefined>) => {
    const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();
    return s ? `?${s}` : "";
  };
  return {
    viewer: () => get("/api/session"),
    work: (filter, cursor) => get(`/api/work${q({ filter, cursor })}`),
    wallet: () => get("/api/wallet"),
    setup: () => get("/api/setup"),
    saveSetup: (input, key) => post("/api/setup", input, key),
    // Pending surfaces (SURFACES): the Worker answers 501 for these until their backend lands.
    home: pending("home"),
    agents: pending("agents"),
    agent: pending("agent"),
    setAgentPaused: (id, paused) => post(`/api/agents/${encodeURIComponent(id)}/${paused ? "pause" : "resume"}`, {}),
    setAgentColor: (id, orb) => post(`/api/agents/${encodeURIComponent(id)}/color`, { orb }),
    approvals: pending("approvals"),
    decide: (handle, vote, key) => post(`/api/approvals/${encodeURIComponent(handle)}/votes`, { vote }, key),
    records: pending("records"),
    connections: pending("connections"),
    cards: pending("cards"),
    mandates: pending("mandates"),
    revokeMandate: (id, key) => post(`/api/mandates/${encodeURIComponent(id)}/revoke`, {}, key),
    policies: pending("policies"),
    audit: pending("audit"),
    members: pending("members"),
    drive: (folder) => get(`/api/drive${folder ? `?folder=${encodeURIComponent(folder)}` : ""}`),
    chat: pending("chat"),
    send: (agentId, text, key) => post(`/api/chat/${encodeURIComponent(agentId)}`, { text }, key),
  };
}
