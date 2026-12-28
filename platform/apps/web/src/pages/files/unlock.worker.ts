import { decryptWorkbook, OoxmlEncryptionError } from "ooxml-encryption";

// One operation with the supplied password. The production worker has no
// network permissions, and the caller terminates it on completion or cancel.
self.onmessage = async ({ data }: MessageEvent<{ bytes: ArrayBuffer; password: string }>) => {
  try {
    if (!data.password || data.password.length > 255 || data.bytes.byteLength > 24 * 1024 ** 2) throw Error();
    const bytes = await decryptWorkbook(new Uint8Array(data.bytes), data.password);
    if (bytes.length > 24 * 1024 ** 2 || bytes.length < 4) throw Error();
    const result = new Uint8Array(bytes).buffer;
    self.postMessage({ result }, { transfer: [result] });
  } catch (e) {
    self.postMessage({ error: e instanceof OoxmlEncryptionError && e.code === "invalidPassword" ? "password" : "unsupported" });
  }
};
