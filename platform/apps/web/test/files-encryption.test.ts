import { describe, expect, it, vi } from "vitest";
import { uploadFile, uploadToRequest, PrivateIdentityError } from "../src/lib/upload";
import type { AdmetosClient } from "../src/client/port";
import { armor, generateX25519Identity } from "age-encryption";
import { blocks, createKey, recipient, recipients, transform, type Job } from "../src/pages/files/encryption/crypt-stream";
const file = (bytes: BlobPart) => new File([bytes], "synthetic");
async function convert(input: File, job: Job, block = 8192) {
  const { stream, size } = await transform(job, { size: input.size, input });
  const result: ArrayBuffer[] = [];
  for await (const bytes of blocks(stream, size, block)) result.push(bytes);
  const saved = new File(result, "test.bin");
  expect(saved.size).toEqual(size);
  return saved;
}
describe("age file integration", () => {
  it("locally prevents accidental upload of a renamed private identity", async () => {
    const { secret } = await createKey();
    const f = file(secret);
    const start = vi.fn();
    const client = { driveStartUpload: start, requestStartUpload: start } as unknown as AdmetosClient;
    await expect(uploadFile(client, f, { folder: null })).rejects.toBeInstanceOf(PrivateIdentityError);
    await expect(uploadToRequest(client, "request", f)).rejects.toBeInstanceOf(PrivateIdentityError);
    expect(start).not.toHaveBeenCalled();
  });
  it("creates single identities, supports either recovery key, rotates a separate copy and validates complete streams", async () => {
    const a = await createKey(),
      b = await createKey(),
      c = await createKey();
    const ka = file(a.secret),
      kb = file(b.secret),
      kc = file(c.secret);
    expect((await recipient(ka)) === a.publicKey).toBe(true);
    await expect(recipient(new File([a.secret, b.secret], "multiple"))).rejects.toThrow();
    expect(() => recipients([a.publicKey, a.publicKey])).toThrow();
    const text = "Local review\n".repeat(78000);
    const sealed = await convert(file(text), { kind: "encrypt", recipients: [a.publicKey, b.publicKey] });
    expect((await sealed.text()).includes("Local review")).toBe(false);
    const rotated = await convert(sealed, { kind: "rotate", key: kb, recipients: [c.publicKey] });
    await expect(convert(rotated, { kind: "decrypt", key: ka })).rejects.toThrow();
    expect((await (await convert(rotated, { kind: "decrypt", key: kc })).text()) === text).toBe(true);
    expect((await (await convert(sealed, { kind: "decrypt", key: ka })).text()) === text).toBe(true);
    await expect(convert(file(rotated.slice(0, -1)), { kind: "decrypt", key: kc })).rejects.toThrow();
  });
  it("interoperates with standard armored files and handles empty and exact-sized parts", async () => {
    const key = file(await generateX25519Identity());
    for (const length of [0, 1, 65535, 65536, 65537, 2 * 65536]) {
      const data = new Uint8Array(length).fill(97);
      const sealed = await convert(file(data), { kind: "encrypt", recipients: [await recipient(key)] });
      const ascii = file(armor.encode(new Uint8Array(await sealed.arrayBuffer())));
      const result = await convert(ascii, { kind: "decrypt", key }, 65536);
      expect((await result.text()) === "a".repeat(length)).toBe(true);
    }
  });
  it("never commits an incomplete or oversized stream, even with no bytes expected", async () => {
    for (const [actual, expected] of [
      [2, 1],
      [0, 2],
      [1, 0],
    ] as const) {
      const source = file(new Uint8Array(actual)).stream();
      await expect(blocks(source, expected, 1).next()).rejects.toThrow();
    }
  });
});
