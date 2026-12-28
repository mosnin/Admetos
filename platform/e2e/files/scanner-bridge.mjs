// Test-only bridge. No public socket or network required inside the scanner.
// Accept synthetic fixtures only. Omit all request metadata except the size.
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const bad = (res) => res.writeHead(503).end();
const worker = createServer((req, res) => {
  const size = Number(req.headers["x-files-length"]);
  if (req.method !== "POST" || req.url !== "/scan" || !Number.isInteger(size) || size < 1 || size > 32 * 1024 ** 2) return bad(res);
  const engine = spawn("docker", ["exec", "-i", "admetos-local-scanner-tests", "nc", "-w", "90", "127.0.0.1", "8080"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const output = [];
  engine.stdout.on("data", (c) => {
    output.push(c);
    const bytes = Buffer.concat(output);
    const sep = bytes.indexOf("\r\n\r\n");
    if (bytes.length > 2048) {
      engine.kill();
      return;
    }
    if (sep < 0) return;
    const size = Number(/content-length:\s*(\d+)/i.exec(bytes.subarray(0, sep).toString())?.[1]);
    if (!Number.isInteger(size) || bytes.length >= sep + 4 + size) engine.stdin.end();
  });
  engine.stdin.on("error", () => {});
  engine.on("close", (code) => {
    if (res.destroyed) return;
    const [head, body] = Buffer.concat(output).toString("utf8").split("\r\n\r\n");
    if (code !== 0 || !head?.startsWith("HTTP/1.1 200 ") || !body) return bad(res);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(body);
  });
  res.on("close", () => {
    engine.stdin.end();
    if (!res.writableEnded) engine.kill();
  });
  engine.stdin.write(
    "POST /scan HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/octet-stream\r\nContent-Length: " +
      size +
      "\r\nX-Files-Length: " +
      size +
      "\r\nConnection: close\r\n\r\n",
  );
  req.pipe(engine.stdin, { end: false });
});
worker.listen(8797, "127.0.0.1");
