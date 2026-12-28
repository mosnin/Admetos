import { staticPage } from "./static-page";
self.onmessage = ({ data }: MessageEvent<string>) => {
  try {
    self.postMessage(staticPage(data));
  } catch {
    self.postMessage(null);
  }
};
