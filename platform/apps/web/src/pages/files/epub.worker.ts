import { parseBook } from "./epub-data";

self.onmessage = async ({ data }: { data: { id: number; bytes?: ArrayBuffer } }) => {
  const { id, bytes } = data;
  if (!bytes) self.postMessage({ id, ready: true });
  else self.postMessage({ id, value: await parseBook(bytes) });
};
