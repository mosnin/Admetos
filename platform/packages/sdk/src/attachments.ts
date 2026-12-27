/**
 * Drive app spaces (ADR 0053, decision 13). Server-side only. A file name or
 * upload ticket is not a product permission. Authorize before using the client
 * and recheck the specific product binding before attaching or serving a result.
 */
import * as z from "zod";
import {
  AppId,
  GrantRevision,
  DRIVE_APP_SCOPE,
  DRIVE_AUDIENCE,
  DRIVE_MAX_FILE_BYTES,
  DRIVE_PART_BYTES,
  DriveFile,
  DriveFileId,
  DriveName,
  DriveUploadId,
  DriveUploadToken,
  DriveVersionId,
  driveFileIdOf,
  driveUrn,
  type DriveUploadTicket,
} from "@admetos/contracts";
import { AdmetosError } from "./http.js";
import { serviceBase, type CallOptions } from "./transport.js";
import { attachmentTransport, type AttachmentTransport, type DriveCall } from "./attachment-http.js";
import { partCount, type AttachmentSource } from "./attachment-source.js";

export { prepareAttachment, type AttachmentReader, type AttachmentSource } from "./attachment-source.js";

/** Request this resource alone with appToken, for one active installation. */
export const ATTACHMENT_GRANT = Object.freeze({ resource: DRIVE_AUDIENCE, scopes: Object.freeze([DRIVE_APP_SCOPE] as const) });

export interface AttachmentOptions extends Omit<AttachmentTransport, "active"> {
  baseUrl: string;
  appId: string;
  /** Immutable organization identifier. Do not pass a workspace slug. */
  orgId: string;
  now?: () => number;
  /** Local advance/cancel operations at once. Default 1, maximum 16. A pending transport keeps its place after caller timeout. */
  maxTransfers?: number;
  /** Without this binding, a managed ticket can only resume on the original client.
   * Bind it to one installation and workflow to survive process restarts. */
  installation?: {
    grant: GrantRevision;
    /** Check current product permission for this workflow, before each request and before releasing evidence. */
    current(grant: Readonly<GrantRevision>, signal: AbortSignal): boolean | Promise<boolean>;
  };
}

export interface AttachmentDescription {
  name: string;
  mediaType?: string;
}

/** Minimal metadata. A version can exist and still be unfit for display. */
export interface AttachmentFile {
  urn: string;
  versionId: string;
  scan: "pending" | "clean" | "blocked";
  trashed: boolean;
  bytes: number;
  mediaType: string;
}
export interface AttachmentBody {
  body: ReadableStream<Uint8Array>;
  bytes: number;
  mediaType: string;
  versionId: string;
}

/** Secret. Store this record inside one trusted workflow. Never send it to the model, logs or events. */
export interface AttachmentReservation {
  format: 1;
  grant: GrantRevision;
  baseUrl: string;
  appId: string;
  orgId: string;
  name: string;
  bytes: number;
  checksum: string;
  ticket: DriveUploadTicket;
}

export type AttachmentState =
  | { state: "open"; missing: number[]; expiresAt: string }
  | { state: "aborted" | "completing" }
  | { state: "superseded"; urn: string; versionId: string }
  | { state: "completed"; file: AttachmentFile };

export interface AttachmentSpace {
  /** Intentional delegation. Returns a one-upload credential for a trusted transfer client. */
  startUpload(
    input: AttachmentDescription & { bytes: number; replace?: string },
    options?: CallOptions
  ): Promise<DriveUploadTicket>;
  /** Start a fresh, resumable server upload. Persist the result privately before advancing. */
  reserve(input: AttachmentDescription, source: AttachmentSource, options?: CallOptions): Promise<AttachmentReservation>;
  /** Inspect without completing, cancelling, retrying or starting another upload. */
  inspect(reservation: AttachmentReservation, options?: CallOptions): Promise<AttachmentState>;
  /** One uploader per ticket. Send at most maxParts missing parts (default 1, maximum 16) and finish when possible. */
  advance(
    reservation: AttachmentReservation,
    source: AttachmentSource,
    options?: CallOptions & { maxParts?: number }
  ): Promise<AttachmentState>;
  /** Try to release an open reservation, then observe. Completion may have won. */
  cancel(reservation: AttachmentReservation, options?: CallOptions): Promise<AttachmentState>;
  file(urn: string, options?: CallOptions): Promise<AttachmentFile>;
  /** One clean, current version. Consume or cancel the stream. No public viewing URL is returned. */
  read(urn: string, versionId: string, options?: CallOptions): Promise<AttachmentBody>;
  /** Applies to the file, across versions. No version precondition. Permanent deletion must be explicit. */
  remove(urn: string, options?: CallOptions & { forever?: boolean }): Promise<void>;
}

const Bytes = z.number().int().min(0).max(DRIVE_MAX_FILE_BYTES);
const Checksum = z.string().regex(/^[0-9a-f]{64}$/);
const Time = z.iso.datetime();
const Part = z.number().int().min(1).max(partCount(DRIVE_MAX_FILE_BYTES));
const Ticket = z.object({
  uploadId: DriveUploadId,
  token: DriveUploadToken,
  url: z.string(),
  partBytes: z.literal(DRIVE_PART_BYTES),
  parts: Part,
  expiresAt: Time,
});
const Stored = z.strictObject({
  format: z.literal(1),
  grant: GrantRevision,
  baseUrl: z.string(),
  appId: AppId,
  orgId: z.string().min(1).max(200),
  name: DriveName,
  bytes: Bytes,
  checksum: Checksum,
  ticket: Ticket,
});
const Status = z.object({
  status: z.enum(["open", "completing", "completed", "aborted"]),
  received: z.array(Part).max(partCount(DRIVE_MAX_FILE_BYTES)),
  parts: Part,
  expiresAt: Time,
  fileId: DriveFileId.optional(),
  versionId: DriveVersionId.optional(),
});

function rejected(): never {
  throw new AdmetosError("invalid_argument");
}
function invalid(): never {
  throw new AdmetosError("invalid_response");
}
function checked<T>(type: z.ZodType<T>, value: unknown): T {
  const x = type.safeParse(value);
  return x.success ? x.data : invalid();
}
function idFor(urn: string): string {
  if (typeof urn !== "string") rejected();
  return driveFileIdOf(urn) ?? rejected();
}
function info(f: DriveFile): AttachmentFile {
  return {
    urn: f.urn,
    versionId: f.versionId,
    scan: f.scan,
    trashed: f.trashedAt !== null,
    bytes: f.bytes,
    mediaType: f.mediaType,
  };
}

export function attachmentSpace(options: AttachmentOptions): AttachmentSpace {
  const { appId, orgId, now = Date.now } = options;
  if (!AppId.safeParse(appId).success || !z.string().min(1).max(200).safeParse(orgId).success) rejected();
  const baseUrl = serviceBase(options.baseUrl);
  const binding = options.installation;
  const parsed = GrantRevision.safeParse(
    binding === undefined ? { installationId: crypto.randomUUID(), revision: 1 } : binding?.grant
  );
  if (!parsed.success || (binding !== undefined && typeof binding?.current !== "function")) rejected();
  const grant = Object.freeze(parsed.data);
  const current = binding?.current.bind(binding);
  const run = attachmentTransport(baseUrl, {
    token: options.token,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    active: current ? (signal) => current(grant, signal) : undefined,
  });
  const maxTransfers = options.maxTransfers ?? 1;
  if (!Number.isInteger(maxTransfers) || maxTransfers < 1 || maxTransfers > 16) rejected();
  const busy = new Set<string>();
  const path = (id: string) => "/v1/uploads/" + id;
  const matches = (ticket: DriveUploadTicket, bytes: number) =>
    ticket.url === baseUrl + path(ticket.uploadId) && ticket.parts === partCount(bytes);

  function snapshot(value: AttachmentReservation): AttachmentReservation {
    const r = Stored.safeParse(value);
    if (
      !r.success ||
      r.data.baseUrl !== baseUrl ||
      r.data.appId !== appId ||
      r.data.orgId !== orgId ||
      !matches(r.data.ticket, r.data.bytes)
    )
      rejected();
    if (r.data.grant.installationId !== grant.installationId || r.data.grant.revision !== grant.revision) {
      throw new AdmetosError("precondition_failed");
    }
    return r.data;
  }
  function live(expiry: string) {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0 || Date.parse(expiry) <= t) throw new AdmetosError("precondition_failed");
  }
  async function start(c: DriveCall, desc: AttachmentDescription, bytes: number, replace?: string) {
    const { name, mediaType } = desc;
    if (
      !DriveName.safeParse(name).success ||
      !Bytes.safeParse(bytes).success ||
      (mediaType !== undefined && (typeof mediaType !== "string" || mediaType.length > 100))
    )
      rejected();
    if (replace !== undefined) idFor(replace);
    const body = JSON.stringify({ name, bytes, mediaType, replace });
    const t = checked(Ticket, await c.json("/v1/uploads", "POST", body, undefined, 201));
    if (!matches(t, bytes)) invalid();
    live(t.expiresAt);
    return t;
  }
  function bound(f: DriveFile, id: string) {
    if (
      f.id !== id ||
      f.urn !== driveUrn("file", id) ||
      f.orgId !== orgId ||
      f.space.kind !== "app" ||
      f.space.appId !== appId ||
      f.bytes > DRIVE_MAX_FILE_BYTES
    )
      invalid();
    return f;
  }
  async function metadata(c: DriveCall, id: string) {
    const answer = checked(z.object({ file: DriveFile }), await c.json("/v1/files/" + id));
    return bound(answer.file, id);
  }
  async function observe(c: DriveCall, r: AttachmentReservation): Promise<AttachmentState> {
    const t = r.ticket;
    const state = checked(Status, await c.json(path(t.uploadId), "GET", undefined, t.token));
    if (state.parts !== t.parts || state.received.some((n, i, a) => n > t.parts || (i > 0 && n <= a[i - 1]!))) invalid();
    if (state.status === "completed") {
      // Completed uploads no longer need their part rows. The ticket identifies
      // the original version even when a repeated completion returns a later file.
      if (!state.fileId || !state.versionId) invalid();
      const f = await metadata(c, state.fileId);
      if (f.versionId !== state.versionId) return { state: "superseded", urn: f.urn, versionId: state.versionId };
      if (
        f.version !== 1 ||
        f.bytes !== r.bytes ||
        f.sha256 !== r.checksum ||
        f.name !== r.name ||
        f.createdBy.type !== "app" ||
        f.createdBy.id !== appId
      )
        invalid();
      return { state: "completed", file: info(f) };
    }
    if (state.fileId !== undefined || state.versionId !== undefined) invalid();
    if (state.status !== "open") return { state: state.status };
    const received = new Set(state.received);
    const missing = Array.from({ length: t.parts }, (_, i) => i + 1).filter((n) => !received.has(n));
    // Opening Drive uses separate clock reads for the row and the returned ticket.
    const expiresAt = Date.parse(t.expiresAt) < Date.parse(state.expiresAt) ? t.expiresAt : state.expiresAt;
    return { state: "open", missing, expiresAt };
  }
  async function advance(
    c: DriveCall,
    r: AttachmentReservation,
    source: AttachmentSource,
    max: number
  ): Promise<AttachmentState> {
    if (!Number.isInteger(max) || max < 1 || max > 16) rejected();
    if (source.bytes !== r.bytes || source.checksum !== r.checksum) throw new AdmetosError("precondition_failed");
    const part = source.part.bind(source);
    const state = await observe(c, r);
    if (state.state !== "open") return state;
    const { uploadId, token } = r.ticket;
    const url = path(uploadId);
    for (const n of state.missing.slice(0, max)) {
      live(state.expiresAt);
      const bytes = await part(n, c.signal);
      const expected = Math.min(DRIVE_PART_BYTES, r.bytes - (n - 1) * DRIVE_PART_BYTES);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== expected) throw new AdmetosError("precondition_failed");
      live(state.expiresAt);
      const ack = checked(z.object({ n: Part, bytes: Bytes }), await c.json(url + "/parts/" + n, "PUT", bytes, token));
      if (ack.n !== n || ack.bytes !== expected) invalid();
    }
    if (state.missing.length > max) return { ...state, missing: state.missing.slice(max) };
    live(state.expiresAt);
    const f = checked(DriveFile, await c.json(url + "/complete", "POST", undefined, token));
    bound(f, f.id);
    const current = await observe(c, r);
    if (current.state !== "completed" && current.state !== "superseded") invalid();
    if ((current.state === "completed" ? current.file.urn : current.urn) !== f.urn) invalid();
    return current;
  }

  // Inside the deadline so an ignored abort cannot release a permit early. This
  // protects one instance. A durable workflow needs a single driver across hosts.
  function change(
    r: AttachmentReservation,
    opts: CallOptions | undefined,
    work: (c: DriveCall, pinned: AttachmentReservation) => Promise<AttachmentState>
  ) {
    return run(opts, async (c) => {
      const pinned = snapshot(r);
      const id = pinned.ticket.uploadId;
      if (busy.has(id) || busy.size >= maxTransfers) throw new AdmetosError("capacity_exhausted");
      busy.add(id);
      try {
        return await work(c, pinned);
      } finally {
        busy.delete(id);
      }
    });
  }

  return {
    startUpload: (input, opts) => run(opts, (c) => start(c, input, input.bytes, input.replace)),
    reserve: (input, source, opts) =>
      run(opts, async (c) => {
        const { name } = input;
        const { bytes, checksum } = source;
        if (!Checksum.safeParse(checksum).success) rejected();
        const ticket = await start(c, input, bytes);
        return { format: 1, grant, baseUrl, appId, orgId, name, bytes, checksum, ticket };
      }),
    inspect: (r, opts) => run(opts, (c) => observe(c, snapshot(r))),
    advance: (r, source, opts) => change(r, opts, (c, pinned) => advance(c, pinned, source, opts?.maxParts ?? 1)),
    cancel: (reservation, opts) =>
      change(reservation, opts, async (c, r) => {
        const { uploadId, token } = r.ticket;
        await c.json(path(uploadId), "DELETE", undefined, token, 204);
        return observe(c, r);
      }),
    file: (urn, opts) => run(opts, async (c) => info(await metadata(c, idFor(urn)))),
    read: (urn, versionId, opts) =>
      run(opts, async (c) => {
        const id = idFor(urn);
        if (!DriveVersionId.safeParse(versionId).success) rejected();
        const f = await metadata(c, id);
        if (f.versionId !== versionId) throw new AdmetosError("conflict");
        if (f.scan !== "clean" || f.trashedAt !== null)
          throw new AdmetosError("forbidden", true, f.scan === "blocked" ? 451 : undefined);
        const signed = checked(
          z.object({ url: z.string(), expiresAt: Time }),
          await c.json("/v1/files/" + id + "/url", "POST", "{}")
        );
        // Check file and version before using this short-lived URL inside the process.
        // Do not forward an app token or a ticket with the content request.
        const prefix = baseUrl + "/c/" + id + "/";
        if (!signed.url.startsWith(prefix)) invalid();
        const suffix = signed.url.slice(prefix.length);
        const match = /^(ver_[A-Za-z0-9]{16,40})\?exp=([0-9]{1,12})&d=i&sig=[0-9a-f]{64}$/.exec(suffix);
        if (!match || Date.parse(signed.expiresAt) !== Number(match[2]) * 1000) invalid();
        if (match[1] !== versionId) throw new AdmetosError("conflict");
        live(signed.expiresAt);
        return { versionId, bytes: f.bytes, ...(await c.bytes(signed.url, f.bytes)) };
      }),
    remove: (urn, opts) =>
      run(opts, async (c) => {
        if (opts?.forever !== undefined && typeof opts.forever !== "boolean") rejected();
        const route = "/v1/files/" + idFor(urn) + (opts?.forever === true ? "?forever=1" : "");
        await c.json(route, "DELETE", undefined, undefined, 204);
      }),
  };
}
