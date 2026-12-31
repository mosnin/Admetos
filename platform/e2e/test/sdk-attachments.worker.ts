// Synthetic local traffic, routed exclusively through the private service binding.
import { DRIVE_MAX_FILE_BYTES, DRIVE_PART_BYTES } from "@admetos/contracts";
import { attachmentSpace, prepareAttachment, type AttachmentState } from "@admetos/sdk/attachments";
import { AdmetosError } from "@admetos/sdk/http";

export default {
  async fetch(request: Request, env: { DRIVE: Fetcher; TOKEN: string; ORG: string; LARGE: string }) {
    const bytes = Number(new URL(request.url).pathname.slice(1));
    const large = bytes === DRIVE_MAX_FILE_BYTES && env.LARGE === "1";
    if (!large && ![0, 39, DRIVE_PART_BYTES + 1].includes(bytes)) return new Response(null, { status: 404 });
    const events: [string, number, string | null][] = [];
    const parts: number[] = [];
    const lost: string[] = [];
    const options = {
      baseUrl: "https://files.example.org",
      appId: "notes",
      orgId: env.ORG,
      token: () => env.TOKEN,
      installation: { grant: { installationId: "test", revision: 1 }, current: () => true },
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await env.DRIVE.fetch(String(input), init);
        const path = new URL(String(input)).pathname;
        const method = init?.method ?? "GET";
        events.push([method, response.status, response.headers.get("content-length")]);
        if (method === "PUT") parts.push(Number(path.split("/").at(-1)));
        if (
          large &&
          response.ok &&
          ((path.endsWith("/parts/1") && lost.length === 0) || (path.endsWith("/complete") && lost.length === 1))
        ) {
          await response.body?.cancel();
          lost.push(method);
          throw new Error("Drop local reply after success");
        }
        return response;
      }) as typeof fetch,
    };
    let advances = 0,
      count = 0;
    const report = () => ({ events, parts, lost, advances, count });
    try {
      const source = await prepareAttachment({
        bytes,
        read(offset, n) {
          const index = 1 + offset / DRIVE_PART_BYTES;
          const data = new Uint8Array(n).fill(index % 251);
          if (n >= 4) new DataView(data.buffer).setUint32(0, index);
          return data;
        },
      });
      const space = attachmentSpace(options);
      const ticket = await space.reserve({ name: "files.bin" }, source);
      let state: AttachmentState;
      do {
        if (++advances > 42) throw new Error("Too many windows");
        try {
          state = await attachmentSpace(options).advance(ticket, source, { maxParts: large ? 16 : 1 });
        } catch (e) {
          if (!large || !(e instanceof AdmetosError && e.code === "unavailable" && e.sent)) throw e;
          state = await attachmentSpace(options).inspect(ticket);
        }
      } while (state.state === "open");
      if (state.state !== "completed") throw new Error("Expected completion");
      const { urn, versionId } = state.file;
      const download = await space.read(urn, versionId);
      const reader = download.body.getReader();
      // The combined e2e check also loads the DOM declaration of crypto.
      const workerCrypto = crypto as Crypto & { DigestStream: typeof DigestStream };
      const stream = new workerCrypto.DigestStream("SHA-256");
      const writer = stream.getWriter();
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        count += chunk.value.byteLength;
        await writer.write(chunk.value);
      }
      await writer.close();
      const digest = Array.from(new Uint8Array(await stream.digest), (b) => b.toString(16).padStart(2, "0")).join("");
      return Response.json({ ...report(), digest, scan: state.file.scan, checksum: source.checksum });
    } catch (error) {
      return Response.json(
        { ...report(), error: error instanceof AdmetosError ? error.code : "fixture error" },
        { status: 500 }
      );
    }
  },
};
