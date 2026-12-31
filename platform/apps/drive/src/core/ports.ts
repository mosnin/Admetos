import type { Rendition } from "@admetos/contracts";
import type { Principal } from "./identity.js";

/**
 * The object store port (ADR 0052 decision 3, ADR 0053 decision 4). Drive
 * keeps bytes behind this interface and nowhere else; R2 is the adapter in
 * production (`r2BlobStore`), the in-memory store in tests and local
 * development (`memoryBlobStore`). Keys are built from ids only.
 */
export interface BlobObject {
  size: number;
  body: ReadableStream<Uint8Array>;
}

export type ReadSpan = { offset: number; length: number; playback?: boolean };

export interface BlobStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Full object length without reading the body. Null means confirmed absence.
   * Temporary errors must throw. Older adapters can supply get alone. */
  size?(key: string): Promise<number | null>;
  /** The object, or the range `[offset, offset + length)` of it. Null when there is none. */
  get(key: string, range?: ReadSpan): Promise<BlobObject | null>;
  delete(keys: string[]): Promise<void>;
  createMultipart(key: string, contentType: string): Promise<string>;
  uploadPart(key: string, uploadId: string, n: number, bytes: Uint8Array): Promise<string>;
  completeMultipart(key: string, uploadId: string, parts: { n: number; etag: string }[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
}

/** Optional internal-only text recognition. A service binding receives raw
 * bytes, no filenames, credentials, object keys or external callback URLs. */
export interface OcrEngine {
  visual?: Pick<Fetcher, "fetch">;
  searchable?(bytes: Uint8Array): Promise<Uint8Array>;
  extract(bytes: Uint8Array, type: string): Promise<string | null>;
}

export interface Thumbnailer {
  /** A WebP no larger than THUMBNAIL_PX on its longest side, or null when the image should have none. Throws when it could not try. */
  thumbnail(bytes: Uint8Array): Promise<Uint8Array | null>;
}

export interface Renderer {
  poster?(body: ReadableStream<Uint8Array>, bytes: number, extension: string): Promise<Uint8Array | null>;
  convert(body: ReadableStream<Uint8Array>, bytes: number, format: Rendition, extension: string): Promise<Uint8Array>;
}

/**
 * The scan hook (ADR 0053 decision 6). Every version is scanned before it
 * can be read by anyone but its uploader: `blocked` is never served, to
 * anyone, and publishes `file.blocked`. The built-in scanner refuses the
 * EICAR test file and executables (Drive is not a way to hand an agent or a
 * colleague a program); an operator puts a real engine behind the same port.
 */
export type ScanVerdict = "clean" | "blocked";

export interface Scanner {
  readonly managed?: boolean;
  readonly maxFileBytes?: number;
  scan(input: {
    head: Uint8Array;
    mediaType: string;
    bytes: number;
    text: string | null;
    open?: () => Promise<ReadableStream<Uint8Array>>;
  }): Promise<ScanVerdict>;
}

type CandidatePage = { actor: Principal; now: number; offset: number };

type ExpectedText = { version: string; stamp: string };

export interface FullTextIndex {
  put(orgId: string, fileId: string, name: string, body: string, expected?: ExpectedText): Promise<void>;
  remove(fileIds: string[]): Promise<void>;
  query(orgId: string, query: string, limit: number, page?: CandidatePage): Promise<string[]>;
}

export interface SemanticIndex {
  put(orgId: string, fileId: string, text: string): Promise<void>;
  remove(orgId: string, fileIds: string[]): Promise<void>;
  query(orgId: string, text: string, limit: number): Promise<string[]>;
}

/** Mail is off unless an operator supplies a dedicated secret and either
 * a private mail service or a transactional sender. No link, address book,
 * file name, message or tenant identifier is sent with a visitor code. */
export interface VisitorService {
  origin: string;
  secret: string;
  send(to: string, code: string): Promise<void>;
}
