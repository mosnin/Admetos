// Messages must belong to both the requesting transaction and its exact
// popup. A different window on the registered origin is not the sender.
interface WindowRequest<T> {
  url: URL;
  signal?: AbortSignal;
  match: Record<string, string>;
  cancel: T;
  purpose: "pick" | "offer";
  // Undefined keeps waiting for a valid reply. Null is a picker cancel.
  receive(data: Record<string, unknown>, send: (message: object) => void): T | undefined;
}

export function filesWindow<T>({ url, signal, match, cancel, receive, purpose }: WindowRequest<T>): Promise<T> {
  signal?.throwIfAborted();
  const pick = purpose === "pick";
  const popup = window.open(url.href, "_blank", pick ? "popup,width=1050,height=760" : "popup,width=920,height=800");
  if (!popup) throw new Error(pick ? "Allow pop-ups to choose a file" : "Allow pop-ups to review this Files action");
  const expected = Object.entries(match);
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    function settle(outcome: { value: T } | { error: unknown }) {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      clearTimeout(timeout);
      window.removeEventListener("message", handle);
      signal?.removeEventListener("abort", abort);
      if (!popup!.closed) popup!.close();
      if ("error" in outcome) reject(outcome.error);
      else resolve(outcome.value);
    }
    const send = (message: object) => popup.postMessage(message, url.origin);
    function handle(event: MessageEvent<unknown>) {
      if (finished || event.source !== popup || event.origin !== url.origin) return;
      const data = event.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const reply = data as Record<string, unknown>;
      if (expected.some(([key, value]) => reply[key] !== value)) return;
      try {
        const value = receive(reply, send);
        if (value !== undefined) settle({ value });
      } catch (error) {
        settle({ error });
      }
    }
    const abort = () => settle({ error: signal?.reason ?? new DOMException("Files action canceled", "AbortError") });
    const poll = setInterval(
      () => {
        if (popup.closed) settle({ value: cancel });
      },
      pick ? 600 : 400,
    );
    const timeout = setTimeout(
      () =>
        settle({
          error: new Error(pick ? "The Files picker timed out" : "Files action timed out. Check Files before retrying."),
        }),
      (pick ? 15 : 30) * 60_000,
    );
    window.addEventListener("message", handle);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
