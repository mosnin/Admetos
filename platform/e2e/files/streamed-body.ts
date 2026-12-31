import { vi } from "vitest";

// Node's Request requires duplex for streamed input. The underlying Worker
// routes receive ordinary WHATWG requests, without a Content-Length hint.
export function streamed(chunks: Uint8Array[], headers: Record<string, string>, method = "POST") {
  const cancel = vi.fn();
  let reads = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[reads++];
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return { init: { method, headers, body, duplex: "half" } as RequestInit, cancel, reads: () => reads };
}
