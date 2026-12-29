/** Never buffer an unbounded or wrongly typed reply from a private processor.
 * JSON processors declare the exact length and every caller validates its schema. */
export async function privateJson(result: Response, max: number): Promise<unknown> {
  const length = Number(result.headers.get("x-files-length") ?? result.headers.get("content-length"));
  if (
    !result.ok ||
    !result.body ||
    !Number.isSafeInteger(length) ||
    length < 3 ||
    length > max ||
    result.headers.get("content-type") !== "application/json"
  ) {
    await result.body?.cancel();
    throw new Error("Unexpected processor reply");
  }
  const buffer = new Uint8Array(length),
    reader = result.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const r = await reader.read();
      if (r.done) break;
      if (offset + r.value.byteLength > length) throw new Error("Processor reply exceeds declared length");
      buffer.set(r.value, offset);
      offset += r.value.byteLength;
    }
    if (offset !== length) throw new Error("Incomplete processor reply");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
