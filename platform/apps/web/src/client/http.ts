// The http adapter: the browser talks only to its own origin (/api, the app's Worker). The Worker holds
// the person's tokens server side and calls the platform (ADR 0050); no token, vendor SDK or platform
// origin reaches this code. Responses are already in the app's shapes (types.ts).
import { type AdmetosClient, ClientError, type ClientErrorCode, SURFACES, type Surface } from "./port";
import type { DriveShareView } from "./types";

const STATUS: Record<number, ClientErrorCode> = { 400: "invalid", 401: "unauthenticated", 402: "unpaid", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "full" };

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
  if (res.status === 413) {
    // Too big for one file, or the workspace's storage is full: the Worker names which.
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ClientError(body.error === "too_large" ? "too_large" : "full");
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
    members: () => get("/api/members"),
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
    connections: () => get("/api/connections"),
    slackChannels: (id, cursor) => get(`/api/connections/${encodeURIComponent(id)}/slack/channels${q({ cursor })}`),
    chooseSlackChannels: (id, channels, revision) => post(`/api/connections/${encodeURIComponent(id)}/slack/channels`, { channels, revision }),
    cards: pending("cards"),
    mandates: pending("mandates"),
    revokeMandate: (id, key) => post(`/api/mandates/${encodeURIComponent(id)}/revoke`, {}, key),
    policies: pending("policies"),
    audit: pending("audit"),
    drive: (at = {}) => get(`/api/drive${q({ folder: at.folder, space: at.space && at.space !== "workspace" ? at.space : undefined, trash: at.trash ? "1" : undefined })}`),
    driveSearch: (query) => get(`/api/drive/search${q({ q: query })}`),
    driveUsage: () => get("/api/drive/usage"),
    driveFile: (id) => get(`/api/drive/files/${encodeURIComponent(id)}`),
    driveFolderShares: (id) => get<{ shares: DriveShareView[] }>(`/api/drive/folders/${encodeURIComponent(id)}`).then((r) => r.shares),
    driveNewFolder: (input) => post("/api/drive/folders", input),
    driveStartUpload: (input) => post("/api/drive/uploads", input),
    driveSendPart: (handle, n, bytes) => api(`/api/drive/uploads/${encodeURIComponent(handle)}/parts/${n}`, { method: "POST", body: bytes, headers: { "content-type": "application/octet-stream" } }, fetcher).then(() => undefined),
    driveUploadStatus: (handle) => get(`/api/drive/uploads/${encodeURIComponent(handle)}`),
    driveFinishUpload: (handle) => post(`/api/drive/uploads/${encodeURIComponent(handle)}/complete`, {}),
    driveAbortUpload: (handle) => post(`/api/drive/uploads/${encodeURIComponent(handle)}/abort`, {}).then(() => undefined),
    driveRename: (id, name) => post(`/api/drive/items/${encodeURIComponent(id)}/rename`, { name }).then(() => undefined),
    driveMove: (id, folder) => post(`/api/drive/items/${encodeURIComponent(id)}/move`, { folder }).then(() => undefined),
    driveTrash: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/trash`, {}).then(() => undefined),
    driveRestore: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/restore`, {}).then(() => undefined),
    drivePurge: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/purge`, {}).then(() => undefined),
    drivePurgeCheck: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/purge-check`, {}),
    driveCopy: (id, to) => post(`/api/drive/items/${encodeURIComponent(id)}/copy`, to).then(() => undefined),
    drivePlanCopy: (id, to) => post(`/api/drive/items/${encodeURIComponent(id)}/copy`, to),
    driveApplyPlan: (plan) => post("/api/drive/plans/apply", plan),
    driveRestoreVersion: (id, version) => post(`/api/drive/files/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/restore`, {}).then(() => undefined),
    driveActivity: (target, cursor) => get(`/api/drive/activity?${new URLSearchParams({ ...(target ? { target } : {}), ...(cursor ? { cursor } : {}) })}`),
    driveSetEditLinks: (on) => post("/api/drive/settings/edit-links", { on }).then(() => undefined),
    driveRemember: (id, on) => post(`/api/drive/folders/${encodeURIComponent(id)}/remember`, { on }).then(() => undefined),
    driveOpenWith: (id) => get(`/api/drive/files/${encodeURIComponent(id)}/open-with`),
    driveShare: (id, to, role) => post(`/api/drive/items/${encodeURIComponent(id)}/shares`, { to, role }),
    driveUnshare: (id) => post(`/api/drive/shares/${encodeURIComponent(id)}/revoke`, {}).then(() => undefined),
    driveRequestFiles: (id, input) => post(`/api/drive/folders/${encodeURIComponent(id)}/requests`, input),
    fileRequest: (token) => get(`/api/requests/${encodeURIComponent(token)}`),
    requestStartUpload: (token, input) => post(`/api/requests/${encodeURIComponent(token)}/uploads`, input),
    requestSendPart: (token, handle, n, bytes) => api(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}/parts/${n}`, { method: "POST", body: bytes, headers: { "content-type": "application/octet-stream" } }, fetcher).then(() => undefined),
    requestUploadStatus: (token, handle) => get(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}`),
    requestFinishUpload: (token, handle) => post(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}/complete`, {}),
    requestAbortUpload: (token, handle) => post(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}/abort`, {}).then(() => undefined),
    chat: pending("chat"),
    send: (agentId, text, key) => post(`/api/chat/${encodeURIComponent(agentId)}`, { text }, key),
  };
}
