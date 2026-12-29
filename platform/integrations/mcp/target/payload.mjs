// Private pipe from the isolated Python compiler. A loader may already
// have made fd 0 nonblocking. Only parse after a clean end of stream.
export async function readPayload(maxBytes, stream = process.stdin) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw Error();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let total = 0;
  let text = "";
  for await (const chunk of stream) {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength > maxBytes - total) throw Error();
    total += chunk.byteLength;
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}
