import { staticPage } from "./static-page";
self.onmessage = ({ data: { id, bytes } }: MessageEvent<{ id: number; bytes?: { html: string } }>) => {
  if (!bytes) return void self.postMessage({ id, ready: true });
  try {
    self.postMessage({ id, value: { body: staticPage(bytes.html) } });
  } catch {
    self.postMessage({ id, error: "Page unavailable." });
  }
};
