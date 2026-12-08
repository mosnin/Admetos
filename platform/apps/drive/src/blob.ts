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

export interface BlobStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** The object, or the range `[offset, offset + length)` of it. Null when there is none. */
  get(key: string, range?: { offset: number; length: number }): Promise<BlobObject | null>;
  delete(keys: string[]): Promise<void>;
  createMultipart(key: string, contentType: string): Promise<string>;
  uploadPart(key: string, uploadId: string, n: number, bytes: Uint8Array): Promise<string>;
  completeMultipart(key: string, uploadId: string, parts: { n: number; etag: string }[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
}

export function objectKey(orgId: string, fileId: string, versionId: string): string {
  return `o/${orgId}/${fileId}/${versionId}`;
}

/** R2 through its Worker binding: no S3 keys exist anywhere in Drive. */
export function r2BlobStore(bucket: R2Bucket): BlobStore {
  return {
    async put(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    async get(key, range) {
      const o = await bucket.get(key, range ? { range: { offset: range.offset, length: range.length } } : undefined);
      if (!o) return null;
      return { size: o.size, body: o.body };
    },
    async delete(keys) {
      // R2 deletes up to 1000 keys per call.
      for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
    },
    async createMultipart(key, contentType) {
      return (await bucket.createMultipartUpload(key, { httpMetadata: { contentType } })).uploadId;
    },
    async uploadPart(key, uploadId, n, bytes) {
      return (await bucket.resumeMultipartUpload(key, uploadId).uploadPart(n, bytes)).etag;
    },
    async completeMultipart(key, uploadId, parts) {
      await bucket.resumeMultipartUpload(key, uploadId).complete(parts.map((p) => ({ partNumber: p.n, etag: p.etag })));
    },
    async abortMultipart(key, uploadId) {
      await bucket.resumeMultipartUpload(key, uploadId).abort();
    },
  };
}

/** Deterministic, offline: what the tests and `DRIVE_ALLOW_MEMORY=1` use. */
export function memoryBlobStore(): BlobStore & { objects: Map<string, Uint8Array>; pending: Map<string, Map<number, Uint8Array>> } {
  const objects = new Map<string, Uint8Array>();
  const pending = new Map<string, Map<number, Uint8Array>>();
  let n = 0;
  const stream = (b: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(b);
        c.close();
      },
    });
  return {
    objects,
    pending,
    async put(key, bytes) {
      objects.set(key, bytes.slice());
    },
    async get(key, range) {
      const o = objects.get(key);
      if (!o) return null;
      const b = range ? o.subarray(range.offset, range.offset + range.length) : o;
      return { size: o.length, body: stream(b) };
    },
    async delete(keys) {
      for (const k of keys) objects.delete(k);
    },
    async createMultipart(key) {
      const id = `mpu-${++n}-${key}`;
      pending.set(id, new Map());
      return id;
    },
    async uploadPart(_key, uploadId, part, bytes) {
      const parts = pending.get(uploadId);
      if (!parts) throw new Error("no such multipart upload");
      parts.set(part, bytes.slice());
      return `etag-${part}-${bytes.length}`;
    },
    async completeMultipart(key, uploadId, list) {
      const parts = pending.get(uploadId);
      if (!parts) throw new Error("no such multipart upload");
      const chunks = list.map((p) => {
        const b = parts.get(p.n);
        if (!b || p.etag !== `etag-${p.n}-${b.length}`) throw new Error(`part ${p.n} missing or changed`);
        return b;
      });
      const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      objects.set(key, out);
      pending.delete(uploadId);
    },
    async abortMultipart(_key, uploadId) {
      pending.delete(uploadId);
    },
  };
}
