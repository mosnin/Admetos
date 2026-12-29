import { createServer } from "node:https";
import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";

/** Playwright pauses routed requests before Chromium adds Sec-Fetch-Site.
 * Serve the receiving origin over loopback TLS to exercise real browser
 * headers, cookies and redirects with the product's own origin checks. */
export async function receivingSite(origin: string, handler: (req: Request) => Promise<Response>) {
  const { hostname } = new URL(origin);
  if (hostname !== "candor.sh") throw new Error("Unexpected test origin");
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=" + hostname,
      "-addext",
      "subjectAltName=DNS:" + hostname,
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  );
  const cert = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE"));
  const key = pem.slice(0, pem.indexOf("-----BEGIN CERTIFICATE"));
  const publicKey = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
  const trust = createHash("sha256").update(publicKey).digest("base64");
  const errors: string[] = [];
  const sites: string[] = [];
  const server = createServer({ cert, key }, async (req, res) => {
    try {
      if (req.headers.host !== hostname || !req.url?.startsWith("/app/")) {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      if (req.method === "POST") sites.push(headers.get("sec-fetch-site") ?? "absent");
      headers.set("cf-connecting-ip", "198.51.100.9");
      const input = new Request(origin + req.url, {
        method: req.method ?? "GET",
        headers,
        ...(chunks.length ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
      });
      const output = await handler(input);
      for (const [k, v] of output.headers) if (k !== "set-cookie") res.setHeader(k, v);
      if (output.headers.has("set-cookie")) res.setHeader("set-cookie", output.headers.getSetCookie());
      res.writeHead(output.status).end(Buffer.from(await output.arrayBuffer()));
    } catch (error) {
      errors.push(String(error));
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing port");
  return {
    sites,
    errors,
    args: [
      "--no-proxy-server",
      "--ignore-certificate-errors-spki-list=" + trust,
      `--host-resolver-rules=MAP ${hostname}:443 127.0.0.1:${addr.port},MAP * ~NOTFOUND`,
    ],
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
