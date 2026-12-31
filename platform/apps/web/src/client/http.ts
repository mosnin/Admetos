// The http adapter: the browser talks only to its own origin (/api, the app's Worker). The Worker holds
// the person's tokens server side and calls the platform (ADR 0050); no token, vendor SDK or platform
// origin reaches this code. Responses are already in the app's shapes (types.ts).
import { type AdmetosClient, type ContentOptions, ClientError, type ClientErrorCode, SURFACES, type Surface } from "./port";
import type { DriveShareView, Viewer } from "./types";
import { partTransport } from "./part-progress";

const STATUS: Record<number, ClientErrorCode> = { 400: "invalid", 401: "unauthenticated", 402: "unpaid", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "full", 451: "blocked" };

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
  if (res.status === 423 && path.startsWith("/api/drive/")) throw new ClientError("preserved");
  if (res.status === 503 && path.startsWith("/api/drive/")) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (body?.error === "inspection_held") throw new ClientError("inspection_held");
  }
  if (res.status === 413) {
    // Too big for one file, or the workspace's storage is full: the Worker names which.
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ClientError(body.error === "too_large" ? "too_large" : "full");
  }
  throw new ClientError(STATUS[res.status] ?? "unavailable", undefined, res.status);
}

export function httpClient(transport: typeof fetch = fetch): AdmetosClient {
  // One tab keeps the context it opened with. Realtime refreshes and a new
  // session cookie cannot redirect existing writes, including queued parts.
  let filesContext: string | undefined;
  const invalidate = (reason: string) => {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("admetos:files-context", { detail: reason }));
  };
  const withContext = (send: typeof fetch): typeof fetch => async (input, init) => {
    if (!filesContext || typeof input !== "string" || !/^\/api\/drive(?:[/?]|$)/.test(input)) return send(input, init);
    const headers = new Headers(init?.headers);
    headers.set("x-files-context", filesContext);
    const response = await send(input, { ...init, headers });
    const status = response.headers.get("x-files-context");
    if (status === "changed" || status === "ended") invalidate(status);
    else if (response.status === 401) invalidate("ended");
    return response;
  };
  const fetcher = withContext(transport);
  const pending = (name: Surface) => () => Promise.reject(new ClientError("pending", SURFACES[name].source));
  const get = <T>(path: string) => api<T>(path, {}, fetcher);
  const post = <T>(path: string, body: unknown, key?: string, signal?: AbortSignal) => api<T>(path, { method: "POST", ...(signal ? { signal } : {}), body: JSON.stringify(body), headers: key ? { "idempotency-key": key } : {} }, fetcher);
  const q = (params: Record<string, string | undefined>) => {
    const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();
    return s ? `?${s}` : "";
  };
  const driveContentUrl = (id: string, opts: ContentOptions = {}) =>
    `${opts.folderToken ? "/api/requests/" + encodeURIComponent(opts.folderToken) : "/api/drive"}/files/${encodeURIComponent(id)}/content${q({ v: opts.version, ctx: opts.folderToken ? undefined : filesContext, rendition:opts.rendition, offline:opts.offline?"1":undefined, download: opts.download ? "1" : undefined })}`;
  return {
    viewer: async () => {
      const viewer = await get<Viewer>("/api/session");
      if (filesContext && filesContext !== viewer.filesContext) invalidate("changed");
      else filesContext = viewer.filesContext;
      return viewer;
    },
    work: (filter, cursor) => get(`/api/work${q({ filter, cursor })}`),
    wallet: () => get("/api/wallet"),
    setup: () => get("/api/setup"),
    members: () => get("/api/members"),
    saveSetup: (input, key) => post("/api/setup", input, key),
    // Pending surfaces (SURFACES): the Worker answers 501 for these until their backend lands.
    home: pending("home"),
    agents: pending("agents"),
    agent: (id) => get("/api/agents/" + encodeURIComponent(id)),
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
    files: (input, signal)=>post(input.op==="coSync"?"/api/drive/coedit":input.op==="liveSync"?"/api/drive/live":input.op==="saveDraft"?"/api/drive/drafts":input.op==="updateTrack"?"/api/drive/captions":"/api/drive/actions",input,undefined,signal),
    drive: (at = {}) => {
      const query = q({
        folder:at.folder, collection:at.collection, highlights:at.highlights, browse:at.browse ? JSON.stringify(at.browse) : undefined,
        space:at.space && at.space!=="workspace" ? at.space : undefined, trash:at.trash ? "1" : undefined,
        view:at.view, q:at.query, cursor:at.cursor,
      });
      return at.selection ? post("/api/drive/selection"+query, at.selection) : get("/api/drive"+query);
    },
    driveContentUrl,
    fileWorkspaces: (linked = true) => get("/api/drive/workspaces" + (linked ? "" : "?current=1")),
    fileMeetings: (input,signal) => post("/api/drive/meetings",input,undefined,signal),
    filePush:input=>input?post("/api/drive/file-alerts",input):get("/api/drive/file-alerts"),
    fileDesktop:input=>input?post("/api/drive/desktop",input):get("/api/drive/desktop"),
    driveScan:async(actor,bytes,signal)=>{
      const response=await fetcher("/api/drive/scans",{method:"POST",credentials:"same-origin",redirect:"manual",headers:{"content-type":"application/pdf","x-files-person":actor.person,"x-files-workspace":actor.workspace},body:bytes,signal});
      if(!response.ok)throw new ClientError(STATUS[response.status]??"unavailable");
      const size=Number(response.headers.get("content-length"));
      if(response.headers.get("content-type")!=="application/pdf"||!Number.isInteger(size)||size<12||size>12*1024**2)throw new ClientError("invalid");
      const result=await response.blob();
      if(result.size!==size)throw new ClientError("invalid");
      return result;
    },
    driveStream: async (id,version,actor,signal)=>{
      const response=await fetcher(driveContentUrl(id,{version,offline:true,download:true}),{
        credentials:"same-origin",redirect:"error",cache:"no-store",signal,
        headers:{"x-files-person":actor.person,"x-files-workspace":actor.workspace}
      });
      if(response.status!==200||!response.body)throw new ClientError(STATUS[response.status]??"unavailable");
      return response.body;
    },
    driveRead: async (id, opts) => {
      const range = opts.range;
      const end = range ? range.offset + range.length - 1 : 0;
      // Single-version preview reads can pin a viewer without turning the
      // request into an offline download. Keep each intent unambiguous.
      const actor = opts.previewActor ?? opts.actor;
      if (actor && (!range || !actor.person || !actor.workspace || opts.folderToken || opts.rendition))
        throw new ClientError("invalid");
      if (opts.actor && (!opts.download || !opts.offline || opts.previewActor)) throw new ClientError("invalid");
      if (opts.previewActor && (opts.download || opts.offline)) throw new ClientError("invalid");
      if (range && (!opts.version || ![range.offset,range.length,range.total,end].every(Number.isSafeInteger)
        || range.offset<0 || range.length<1 || range.length>opts.limit || end>=range.total))
        throw new ClientError("invalid");
      const response = await fetcher(driveContentUrl(id, opts), {
        credentials: "same-origin", signal: opts.signal,
        ...(range ? {
          redirect:"error", cache:"no-store",
          headers:{
            Range:"bytes="+range.offset+"-"+end,
            ...(actor ? {"x-files-person":actor.person,"x-files-workspace":actor.workspace} : {}),
          },
        } : {})
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ClientError(STATUS[response.status] ?? "unavailable", undefined, response.status);
      }
      if (range && (response.status!==206 || response.headers.get("content-range")!=="bytes "+range.offset+"-"+end+"/"+range.total)){
        await response.body?.cancel();
        throw new ClientError("invalid");
      }
      if (Number(response.headers.get("content-length")) > opts.limit) {
        await response.body?.cancel();
        throw new ClientError("too_large");
      }
      const reader = response.body?.getReader();
      if (!reader && range) throw new ClientError("invalid");
      if (!reader) return new ArrayBuffer(0);
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      for (; ;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > opts.limit) {
          await reader.cancel();
          throw new ClientError("too_large");
        }
        parts.push(value as Uint8Array<ArrayBuffer>);
      }
      if (range && size!==range.length)throw new ClientError("invalid");
      return new Blob(parts).arrayBuffer();
    },
    drivePicker: (input) => post("/api/drive/picker", input),
    driveDisplay: settings => settings ? post("/api/drive/display", settings) : get("/api/drive/display"),
    drivePreference: (id, action) => post(`/api/drive/items/${encodeURIComponent(id)}/preference`, { action }).then(() => undefined),
    drivePlanBulk: (input) => post("/api/drive/plans/bulk", input),
    driveSearch: (query) => get(`/api/drive/search${q({ q: query })}`),
    driveUsage: () => get("/api/drive/usage"),
    driveArchive: async (ids) => {
      const path = "/api/drive/archive?" + new URLSearchParams(ids.map((id) => [id.startsWith("fld_") ? "folder" : "file", id]));
      // Folder size isn't known locally. Surface a helpful limit or access
      // error before sending the browser to the download.
      if (ids.some(id => id.startsWith("fld_"))) await get(path + "&check=1");
      return path + (filesContext ? "&ctx=" + encodeURIComponent(filesContext) : "");
    },
    driveStorage: () => get("/api/drive/storage"),
    driveSetQuota: (bytes, expected) => post("/api/drive/quota", { bytes, expected }).then(() => undefined),
    driveFile: (id) => get(`/api/drive/files/${encodeURIComponent(id)}`),
    driveFolderShares: (id) => get<{ shares: DriveShareView[] }>(`/api/drive/folders/${encodeURIComponent(id)}`).then((r) => r.shares),
    driveNewFolder: (input) => post("/api/drive/folders", input),
    drivePendingTransfers: () => get("/api/drive/transfers"),
    driveResumeTransfer: (input, signal) => post("/api/drive/transfers/resume", input, undefined, signal),
    driveDiscardTransfer: (id, revision) => post("/api/drive/transfers/discard", { id, revision }).then(() => undefined),
    driveStartUpload: (input) => post("/api/drive/uploads", input),
    driveSendPart: (handle, n, bytes, onSending) => {
      const send = onSending && transport === fetch && typeof XMLHttpRequest !== "undefined"
        ? withContext(partTransport(onSending)) : fetcher;
      return api(`/api/drive/uploads/${encodeURIComponent(handle)}/parts/${n}`, {
        method: "POST", body: bytes, headers: { "content-type": "application/octet-stream" }
      }, send).then(() => undefined);
    },
    driveUploadStatus: (handle) => get(`/api/drive/uploads/${encodeURIComponent(handle)}`),
    driveFinishUpload: (handle) => post(`/api/drive/uploads/${encodeURIComponent(handle)}/complete`, {}),
    driveAbortUpload: (handle) => post(`/api/drive/uploads/${encodeURIComponent(handle)}/abort`, {}).then(() => undefined),
    driveRename: (id, name) => post(`/api/drive/items/${encodeURIComponent(id)}/rename`, { name }).then(() => undefined),
    driveMove: (id, folder) => post(`/api/drive/items/${encodeURIComponent(id)}/move`, { folder }).then(() => undefined),
    driveDeleteTrash: (items) => post("/api/drive/trash/delete", { items }),
    driveTrash: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/trash`, {}).then(() => undefined),
    driveRestore: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/restore`, {}).then(() => undefined),
    drivePurge: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/purge`, {}).then(() => undefined),
    drivePurgeCheck: (id) => post(`/api/drive/items/${encodeURIComponent(id)}/purge-check`, {}),
    driveCopy: (id, to,versionId,drop) => post(`/api/drive/items/${encodeURIComponent(id)}/copy`, {...to,versionId,drop}),
    drivePlanCopy: (id, to, drop) => post(`/api/drive/items/${encodeURIComponent(id)}/copy`, { ...to, drop }),
    driveApplyPlan: (plan) => post("/api/drive/plans/apply", plan),
    driveVersionAction: (id,v,action) => post(`/api/drive/files/${encodeURIComponent(id)}/versions/${encodeURIComponent(v)}/${action}`,{}).then(()=>undefined),
    driveRestoreVersion: (id, version) => post(`/api/drive/files/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/restore`, {}).then(() => undefined),
    driveActivity: (target, cursor) => get(`/api/drive/activity?${new URLSearchParams({ ...(target ? { target } : {}), ...(cursor ? { cursor } : {}) })}`),
    driveSetEditLinks: (on) => post("/api/drive/settings/edit-links", { on }).then(() => undefined),
    driveOpenWith: (id) => get(`/api/drive/files/${encodeURIComponent(id)}/open-with`),
    driveShare: (id, to, role,options) => post(`/api/drive/items/${encodeURIComponent(id)}/shares`, { to, role,...options }),
    driveUnshare: (id) => post(`/api/drive/shares/${encodeURIComponent(id)}/revoke`, {}).then(() => undefined),
    driveRequestFiles: (id, input) => post(`/api/drive/folders/${encodeURIComponent(id)}/requests`, input),
    folderLink: (token, folder, cursor) => get(`/api/requests/${encodeURIComponent(token)}${q({ folder, cursor })}`),
    fileRequest: (token) => get(`/api/requests/${encodeURIComponent(token)}`),
    requestStartUpload: (token, input) => post(`/api/requests/${encodeURIComponent(token)}/uploads`, input),
    requestSendPart: (token, handle, n, bytes) => api(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}/parts/${n}`, { method: "POST", body: bytes, headers: { "content-type": "application/octet-stream" } }, fetcher).then(() => undefined),
    requestUploadStatus: (token, handle) => get(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}`),
    requestFinishUpload: (token, handle) => post(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}/complete`, {}),
    requestAbortUpload: (token, handle) => post(`/api/requests/${encodeURIComponent(token)}/uploads/${encodeURIComponent(handle)}/abort`, {}).then(() => undefined),
    chat: (id) => get("/api/chat/" + encodeURIComponent(id)),
    send: (agentId, text, key) => post(`/api/chat/${encodeURIComponent(agentId)}`, { text }, key),
  };
}
