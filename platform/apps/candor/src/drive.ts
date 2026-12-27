import { DRIVE_PART_BYTES, DriveFileId, driveFileIdOf, driveUrn, type DriveUploadTicket, type Scope } from "@admetos/contracts";
import { ATTACHMENT_GRANT, attachmentSpace, prepareAttachment, type AttachmentFile, type AttachmentSpace } from "@admetos/sdk/attachments";
import { AdmetosError } from "@admetos/sdk/http";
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
  /** The bytes of `versionId`, through a short-lived signed URL that stays inside the Worker. */
  read(org: string, fileId: string, versionId: string): Promise<DriveOutcome<DriveBytes>>;
  /** Trash a file Candor made (a rendition at grant end, M4); `forever` purges it too. */
  remove(org: string, fileId: string, forever?: boolean): Promise<DriveOutcome<null>>;
}

/** The only scope Candor's Drive token ever carries. */
export const DRIVE_SCOPES: Scope[] = [...ATTACHMENT_GRANT.scopes];
export const DRIVE_TOKEN = { audience: ATTACHMENT_GRANT.resource, scopes: DRIVE_SCOPES } as const;

/** The file id in a Drive file URN, or null. Candor stores URNs, never ids or URLs. */
export const fileIdOf = driveFileIdOf;
export const fileUrn = (id: string) => driveUrn("file", id);

function info(file: AttachmentFile): DriveFileInfo {
  // The SDK checks the exact workspace, file binding and app space before returning metadata.
  return { ...file, id: fileIdOf(file.urn)!, inCandorSpace: true };
}

function failure(status: number | null, message: string): { ok: false; code: DriveFailure; message: string } {
  if (status === null || status >= 500 || status === 429) return { ok: false, code: "unavailable", message };
  if (status === 404) return { ok: false, code: "not_found", message };
  if (status === 451) return { ok: false, code: "blocked", message };
  if (status === 409) return { ok: false, code: "conflict", message };
  return { ok: false, code: "refused", message };
}

function urn(id: string): string {
  if (!DriveFileId.safeParse(id).success) throw new AdmetosError("not_found", false, 404);
  return fileUrn(id);
}

/** Each already-authorized product request uses one workspace. No ticket is restored between requests. */
export function httpDrive(opts: { baseUrl: string; tokenFor: (org: string) => Promise<string>; fetch: typeof fetch }): DrivePort {
  async function call<T>(org: string, work: (client: AttachmentSpace) => Promise<T>): Promise<DriveOutcome<T>> {
    try {
      const client = attachmentSpace({
        appId: CANDOR_APP, orgId: org, baseUrl: opts.baseUrl,
        token: () => opts.tokenFor(org), fetch: opts.fetch, timeoutMs: 10_000,
      });
      return { ok: true, value: await work(client) };
    } catch (e) {
      if (!(e instanceof AdmetosError)) return failure(null, "Drive did not answer");
      if (e.code === "conflict") return failure(409, "the file has a newer version than the one confirmed");
      if (e.code === "invalid_argument") return failure(400, "Drive could not use this input");
      if (e.code === "forbidden" && !e.status) return failure(403, "Drive cannot serve this file");
      const status = e.status && e.status >= 400 ? e.status : null;
      return failure(status, status ? `Drive answered ${status}` : "Drive did not confirm the request");
    }
  }
  return {
    startUpload: (org, input) => call(org, (client) => client.startUpload(input)),
    upload: (org, { name, data, mediaType }) => call(org, async (client) => {
      // Member uploads and watermarked renditions are bounded by the product. Use
      // the same private reservation until this call ends and never retry a lost reply.
      if (data.byteLength > 16 * DRIVE_PART_BYTES) throw new AdmetosError("invalid_argument");
      const source = await prepareAttachment(data);
      const upload = await client.reserve({ name, mediaType }, source);
      const result = await client.advance(upload, source, { maxParts: 16 });
      if (result.state !== "completed") throw new AdmetosError("unavailable", true);
      return info(result.file);
    }),
    file: (org, id) => call(org, async (client) => info(await client.file(urn(id)))),
    read: (org, id, version) => call(org, (client) => client.read(urn(id), version)),
    remove: (org, id, forever = false) => call(org, async (client) => {
      await client.remove(urn(id), { forever });
      return null;
    }),
  };
}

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
