import type { DriveUsage } from "@admetos/contracts";
import type { BlobStore, FullTextIndex, OcrEngine, Renderer, Scanner, SemanticIndex, Thumbnailer, VisitorService } from "./ports.js";
import type { CoeditPort, LiveSpace } from "./session-ports.js";

/**
 * Drive's core (ADR 0053). Every entry point takes a `Principal` the caller
 * already verified, resolves the node, checks the principal's level on it,
 * and changes D1 in one batch with the event and the audit row. Bytes go
 * through `BlobStore`; nothing here names R2.
 */
export interface Drive {
  visitor?: VisitorService | undefined;
  filePrincipal?: import("@admetos/contracts").FilesAuthorityBinding["principal"] | undefined;
  storageLocation?: Omit<NonNullable<DriveUsage["storageLocation"]>, "current"> | undefined;
  preservationOrgs?: readonly string[] | undefined;
  coedit?: ((key: string) => CoeditPort) | undefined;
  live?: LiveSpace | undefined;
  fileTemplates?: ((orgId: string) => Promise<import("@admetos/contracts").FileTemplateOption[]>) | undefined;
  fileTarget?: ((orgId: string, urn: string) => Promise<import("@admetos/contracts").FileLinkTarget | null>) | undefined;
  fileInstallation?:
    ((orgId: string, appId: string, origin: string) => Promise<import("@admetos/contracts").InstalledFileProduct | null>) | undefined;
  db: D1Database;
  blobs: BlobStore;
  text: FullTextIndex;
  semantic?: SemanticIndex | undefined;
  scanner?: Scanner | undefined;
  requireScanner?: boolean;
  ocr?: OcrEngine | undefined;
  speech?: Pick<Fetcher, "fetch"> | undefined;
  vision?: Pick<Fetcher, "fetch"> | undefined;
  renderer?: Renderer | undefined;
  /** Makes image thumbnails. Without one, images have none. */
  thumbnailer?: Thumbnailer | undefined;
  /** Runs work after the answer is sent (the Worker's `waitUntil`). Without it, the cron does the work. */
  defer?: ((work: Promise<unknown>) => void) | undefined;
  /** Drive's public origin: upload and content URLs are under it. */
  publicUrl: string;
  /** The key signed content URLs are made with (`DRIVE_URL_SECRET`). */
  urlSecret: string;
  now(): number;
}

export class DriveError extends Error {
  constructor(
    readonly code:
      | "preserved"
      | "not_found"
      | "invalid"
      | "forbidden"
      | "quota_exceeded"
      | "payment_required"
      | "too_large"
      | "conflict"
      | "upload_closed"
      | "blocked"
      | "unavailable"
      | "inspection_held"
      | "idempotency_conflict"
      | "rate_limited"
      | "copy_widens"
      | "link_exhausted",
    message: string,
  ) {
    super(message);
  }
}
