import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE, DRIVE_PART_BYTES, DriveFile, driveFileIdOf, driveUrn, type DriveUploadTicket, type Scope } from "@admetos/contracts";
import { CANDOR_APP } from "./ids.js";

/**
 * Candor's one way to Drive (ADR 0078 decision 4, ADR 0053 decision 13):
 * Candor's machine token for the workspace, holding `drive:app` and nothing
 * else, which Drive confines to Candor's own app space. Candor keeps only a
 * file's URN and the version a person confirmed; the bytes stay in Drive.
 *
 * The port has no way to share a file, make a link or hand out a URL: there
 * is no `share` here on purpose (test/invariants.test.ts holds the source to
 * it). `read` asks Drive for a five-minute signed URL for the file's current
 * version, checks it points at Drive's own origin and at exactly the version
 * Candor expects, fetches it inside the Worker and returns the body. The URL
 * itself never leaves this module.
 */

/** What Candor needs to know about a file. `space` is always checked to be Candor's own before anything is served. */
export interface DriveFileInfo {
  name?:string;
  id: string;
  urn: string;
  versionId: string;
  scan: "pending" | "clean" | "blocked";
  trashed: boolean;
  /** True when the file lives in Candor's app space, and nowhere else. */
  inCandorSpace: boolean;
  mediaType: string;
  bytes: number;
}

export interface DriveBytes {
  body: ReadableStream<Uint8Array>;
  mediaType: string;
  bytes: number | null;
  versionId: string;
}

/** Drive's refusals, narrowed to what Candor acts on. `blocked`: the scan refused the bytes (Drive's 451). */
export type DriveFailure = "not_found" | "blocked" | "conflict" | "refused" | "unavailable";
export type DriveOutcome<T> = { ok: true; value: T } | { ok: false; code: DriveFailure; message: string };

export interface DrivePort {
  /** Open an upload into Candor's app space; the person's browser sends the parts to Drive with the ticket's one-upload credential. */
  startUpload(org: string, input: { name: string; bytes: number; mediaType?: string; replace?: string }): Promise<DriveOutcome<DriveUploadTicket>>;
  /** Upload small bytes from the Worker itself (a watermarked rendition, M4): start, every part, complete. */
  upload(org: string, input: { name: string; data: Uint8Array; mediaType?: string }): Promise<DriveOutcome<DriveFileInfo>>;
  /** A file's state, as Drive answers Candor's token for it. */
  file(org: string, fileId: string): Promise<DriveOutcome<DriveFileInfo>>;
  /** Resolve a time-limited routing receipt under the manager's current session. */
  receivedCopy?(org: string, person: string, receipt: string): Promise<DriveOutcome<DriveFileInfo>>;
  /** The bytes of `versionId`, through a short-lived signed URL that stays inside the Worker. */
  read(org: string, fileId: string, versionId: string): Promise<DriveOutcome<DriveBytes>>;
  /** Trash a file Candor made (a rendition at grant end, M4); `forever` purges it too. */
  remove(org: string, fileId: string, forever?: boolean): Promise<DriveOutcome<null>>;
}

/** The only scope Candor's Drive token ever carries. */
export const DRIVE_SCOPES: Scope[] = [DRIVE_APP_SCOPE as Scope];

/** The file id in a Drive file URN, or null. Candor stores URNs, never ids or URLs. */
export const fileIdOf = driveFileIdOf;
export const fileUrn = (id: string) => driveUrn("file", id);

function info(f: DriveFile): DriveFileInfo {
  return {
    id: f.id,
    urn: f.urn,
    name:f.name,
    versionId: f.versionId,
    scan: f.scan,
    trashed: f.trashedAt !== null,
    inCandorSpace: f.space.kind === "app" && f.space.appId === CANDOR_APP,
    mediaType: f.mediaType,
    bytes: f.bytes,
  };
}

function failure(status: number | null, message: string): { ok: false; code: DriveFailure; message: string } {
  if (status === null || status >= 500 || status === 429) return { ok: false, code: "unavailable", message };
  if (status === 404) return { ok: false, code: "not_found", message };
  if (status === 451) return { ok: false, code: "blocked", message };
  if (status === 409) return { ok: false, code: "conflict", message };
  return { ok: false, code: "refused", message };
}

const TIMEOUT_MS = 10_000;

/** Drive over HTTP, with Candor's `drive:app` machine token for the workspace (ADR 0010). */
export function httpDrive(opts: { baseUrl: string; tokenFor: (org: string) => Promise<string>; fetch: typeof fetch }): DrivePort {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const origin = new URL(base).origin;

  async function call<T>(org: string, method: string, path: string, body?: unknown): Promise<DriveOutcome<T>> {
    let res: Response;
    try {
      res = await opts.fetch(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${await opts.tokenFor(org)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return failure(null, "Drive did not answer");
    }
    if (res.status === 204) return { ok: true, value: null as T };
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      // an empty or non-JSON answer
    }
    if (!res.ok) return failure(res.status, `Drive answered ${res.status}`);
    return { ok: true, value: json as T };
  }

  async function sendParts(ticket: DriveUploadTicket, data: Uint8Array): Promise<DriveOutcome<null>> {
    const auth = { authorization: `Bearer ${ticket.token}` };
    for (let n = 1; n <= ticket.parts; n++) {
      const part = data.slice((n - 1) * ticket.partBytes, Math.min(n * ticket.partBytes, data.length)) as Uint8Array<ArrayBuffer>;
      try {
        const res = await opts.fetch(`${ticket.url}/parts/${n}`, { method: "PUT", headers: auth, body: part, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) return failure(res.status, `Drive refused part ${n}`);
      } catch {
        return failure(null, "Drive did not answer");
      }
    }
    return { ok: true, value: null };
  }

  const port: DrivePort = {
    startUpload(org, input) {
      // A machine token always lands in its own app space; Drive ignores any other space it names.
      return call<DriveUploadTicket>(org, "POST", "/v1/uploads", { name: input.name, bytes: input.bytes, ...(input.mediaType ? { mediaType: input.mediaType } : {}), ...(input.replace ? { replace: input.replace } : {}) });
    },

    async upload(org, input) {
      const started = await port.startUpload(org, { name: input.name, bytes: input.data.length, ...(input.mediaType ? { mediaType: input.mediaType } : {}) });
      if (!started.ok) return started;
      const ticket = started.value;
      if (new URL(ticket.url).origin !== origin) return failure(400, "Drive named an upload elsewhere");
      const sent = await sendParts(ticket, input.data);
      if (!sent.ok) return sent;
      let res: Response;
      try {
        res = await opts.fetch(`${ticket.url}/complete`, { method: "POST", headers: { authorization: `Bearer ${ticket.token}` }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch {
        return failure(null, "Drive did not answer");
      }
      if (!res.ok) return failure(res.status, `Drive answered ${res.status}`);
      // Completing answers the file itself (Drive's `completeUpload`).
      const parsed = DriveFile.safeParse(await res.json().catch(() => null));
      if (!parsed.success) return failure(502, "Drive's answer did not parse");
      return { ok: true, value: info(parsed.data) };
    },

    async receivedCopy(org, person, receipt) {
      if (!/^fcr_[A-Za-z0-9]{24}$/.test(receipt)) return failure(404,"Invalid copy receipt");
      const r = await call<{id?:unknown;versionId?:unknown}>(org,"POST","/v1/received-files",{person,receipt,action:"evidence"});
      if (!r.ok) return r;
      const copy = r.value;
      if (typeof copy?.id !== "string" || typeof copy.versionId !== "string" || !/^ver_[A-Za-z0-9]{16,40}$/.test(copy.versionId))
        return failure(502, "Invalid copy details");
      const result = await port.file(org,copy.id);
      if (!result.ok) return result;
      const file = result.value;
      if (!file.inCandorSpace || file.id!==copy.id || file.versionId !== copy.versionId || file.trashed || file.scan !== "clean")
        return failure(409,"This attachment is unavailable");
      return result;
    },

    async file(org, fileId) {
      if (!/^fil_[A-Za-z0-9]{16,40}$/.test(fileId)) return failure(404, "not a Drive file");
      const r = await call<{ file?: unknown }>(org, "GET", `/v1/files/${fileId}`);
      if (!r.ok) return r;
      const parsed = DriveFile.safeParse(r.value?.file);
      if (!parsed.success) return failure(502, "Drive's answer did not parse");
      return { ok: true, value: info(parsed.data) };
    },

    async read(org, fileId, versionId) {
      if (!/^fil_[A-Za-z0-9]{16,40}$/.test(fileId)) return failure(404, "not a Drive file");
      const signed = await call<{ url?: unknown }>(org, "POST", `/v1/files/${fileId}/url`, {});
      if (!signed.ok) return signed;
      const raw = typeof signed.value?.url === "string" ? signed.value.url : "";
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return failure(502, "Drive's signed URL did not parse");
      }
      // Only Drive's own origin, and only the exact file and version Candor confirmed: a newer version is not served.
      if (url.origin !== origin) return failure(502, "Drive signed a URL on another origin");
      const m = /^\/c\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (!m || m[1] !== fileId) return failure(502, "Drive signed a URL for another file");
      if (m[2] !== versionId) return failure(409, "the file has a newer version than the one confirmed");
      let res: Response;
      try {
        res = await opts.fetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch {
        return failure(null, "Drive did not answer");
      }
      if (!res.ok || !res.body) return failure(res.status, `Drive answered ${res.status}`);
      const len = Number(res.headers.get("content-length"));
      return { ok: true, value: { body: res.body, mediaType: res.headers.get("content-type") ?? "application/octet-stream", bytes: Number.isFinite(len) && len >= 0 ? len : null, versionId } };
    },

    async remove(org, fileId, forever = false) {
      if (!/^fil_[A-Za-z0-9]{16,40}$/.test(fileId)) return failure(404, "not a Drive file");
      const r = await call<null>(org, "DELETE", `/v1/files/${fileId}${forever ? "?forever=1" : ""}`);
      return r.ok ? { ok: true, value: null } : r;
    },
  };
  return port;
}

/** Where Candor's Drive token is minted: Drive's audience, `drive:app` alone. */
export const DRIVE_TOKEN = { audience: DRIVE_AUDIENCE, scopes: DRIVE_SCOPES } as const;

/** A Drive that is not configured: every call is `unavailable`, so nothing is served and nothing is guessed. */
export const unavailableDrive: DrivePort = {
  startUpload: async () => failure(null, "Drive is not configured"),
  upload: async () => failure(null, "Drive is not configured"),
  file: async () => failure(null, "Drive is not configured"),
  read: async () => failure(null, "Drive is not configured"),
  remove: async () => failure(null, "Drive is not configured"),
};

/** One upload part's size, for a page that sends parts itself. */
export const PART_BYTES = DRIVE_PART_BYTES;
