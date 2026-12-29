import { parseMessage } from "./message-data";

// A self-contained, network-disabled worker owns the MIME parser. No
// message body, path or processor error crosses an HTTP boundary.
self.onmessage = async ({ data }: { data: { bytes?: ArrayBuffer; id: number } }) => {
  const { id, bytes } = data;
  if (!bytes) {
    self.postMessage({ id, ready: true });
    return;
  }
  try {
    const value = await parseMessage(bytes);
    self.postMessage({ id, value }, { transfer: value.attachments.map((a) => a.bytes) });
  } catch {
    self.postMessage({ id, failed: true });
  }
};
