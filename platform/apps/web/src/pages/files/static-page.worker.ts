import { staticPage } from "./static-page";
import { staticVector } from "./static-vector";

self.onmessage = ({ data: { id, bytes } }: MessageEvent<{ id: number; bytes?: { html: string } | { svg: string } }>) => {
  if (!bytes) return void self.postMessage({ id, ready: true });
  try {
    self.postMessage({ id, value: "svg" in bytes ? staticVector(bytes.svg) : { body: staticPage(bytes.html) } });
  } catch {
    self.postMessage({ id, error: "Page unavailable." });
  }
};
