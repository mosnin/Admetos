import { offlineMedia, MiB } from "./formats";

// Disconnected WebKit can refuse to read even a local Blob. Detect that
// behavior with a single public byte. Never expose an original file, URL,
// user agent or access token in the probe.
export async function needsInlineMedia(offline: boolean) {
  if (!offline || navigator.onLine) return false;
  try {
    return (await new Blob(["."]).arrayBuffer()).byteLength !== 1;
  } catch {
    return true;
  }
}

function encode(bytes: Uint8Array<ArrayBuffer>) {
  const local = bytes as Uint8Array & { toBase64?: () => string };
  if (local.toBase64) return local.toBase64();
  // Split at complete base64 groups and below Safari's argument limit.
  const parts: string[] = [];
  const step = 3 * 8192;
  for (let i = 0; i < bytes.length; i += step) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + step))));
  return parts.join("");
}

function dataUrl(data: ArrayBuffer, mime: string) {
  if (data.byteLength > 32 * MiB) throw new Error("Offline file too large");
  return "data:" + mime + ";base64," + encode(new Uint8Array(data));
}

// Only non-executable media types accepted by Files. SVG goes to a
// separate drawing reader, never to this function, even in archives.
export function localMedia(data: ArrayBuffer, mime: string, inline: boolean) {
  if (!offlineMedia(mime)) throw new Error("Unsupported local media");
  return inline ? dataUrl(data, mime) : URL.createObjectURL(new Blob([data], { type: mime }));
}

export function releaseLocal(url?: string) {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

// Build only on the explicit download gesture and force octet-stream.
// Never open a data URL in a window or leave the link in the document.
export function downloadLocal(bytes: ArrayBuffer, name: string, inline: boolean) {
  const type = "application/octet-stream";
  const a = document.createElement("a");
  const url = inline ? dataUrl(bytes, type) : URL.createObjectURL(new Blob([bytes], { type }));
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  a.click();
  if (!inline) setTimeout(() => releaseLocal(url), 60000);
}
