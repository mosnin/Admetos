// One synthetic operation, selected by the test. No public routes or external networks.
import { attachmentSpace, prepareAttachment } from "@admetos/sdk/attachments";
import { AdmetosError } from "@admetos/sdk/http";

export default {
  async fetch(request: Request, env: { DRIVE: Fetcher; TOKEN: string; ORG: string }) {
    const bytes = Number(new URL(request.url).pathname.slice(1));
    if (![0, 39, 8 * 1024 * 1024 + 1].includes(bytes)) return new Response(null, { status: 404 });
    const events: [string, number, string | null][] = [];
    const space = attachmentSpace({
      baseUrl: "https://files.example.org",
      appId: "notes",
      orgId: env.ORG,
      token: () => env.TOKEN,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await env.DRIVE.fetch(String(input), init);
        events.push([init?.method ?? "GET", response.status, response.headers.get("content-length")]);
        return response;
      }) as typeof fetch,
    });
    try {
      const source = await prepareAttachment({
        bytes,
        read(offset, n) {
          return new Uint8Array(n).fill(offset === 0 ? 65 : 66);
        },
      });
      const ticket = await space.reserve({ name: "files.bin" }, source);
      let state = await space.advance(ticket, source);
      if (state.state === "open") state = await space.advance(ticket, source);
      if (state.state !== "completed") throw new Error("Expected completion");
      const { urn, versionId } = state.file;
      const download = await space.read(urn, versionId);
      const reader = download.body.getReader();
      let count = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        for (const b of chunk.value) {
          if (b !== (count < 8 * 1024 * 1024 ? 65 : 66)) throw new Error("Unexpected byte");
          count++;
        }
      }
      return Response.json({ events, count, scan: state.file.scan });
    } catch (error) {
      return Response.json({ events, error: error instanceof AdmetosError ? error.code : "fixture error" }, { status: 500 });
    }
  },
};
