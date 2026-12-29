// Test-only relay to a local, network-isolated container. The container has
// no exposed port, no credentials and accepts only synthetic test fixtures.
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const forward = String.raw`
import http.client, sys
body=sys.stdin.buffer.read(128*1024*1024+1)
assert 0 < len(body) <= 128*1024*1024
req=http.client.HTTPConnection("127.0.0.1",8080,timeout=95)
req.request("POST",sys.argv[1],body,headers={
"content-type":sys.argv[2],"x-files-extension":sys.argv[3],"x-files-language":sys.argv[3],"x-files-format":sys.argv[4],"x-files-length":str(len(body))})
r=req.getresponse()
if r.status!=200:sys.exit(2)
sys.stdout.buffer.write(r.read())
`;
const worker = createServer((req, res) => {
  const { url, headers } = req;
  const type = headers["content-type"] ?? "application/octet-stream";
  const ext = (url === "/transcribe" ? headers["x-files-language"] : headers["x-files-extension"]) ?? "";
  const format = headers["x-files-format"] ?? "";
  if (
    req.method !== "POST" ||
    !["/render", "/text", "/searchable", "/visual", "/objects", "/transcribe"].includes(url) ||
    !/^[a-z0-9]{0,10}$/.test(ext) ||
    !["", "paper", "mobile", "compact", "poster", "photo"].includes(format) ||
    !/^[a-z-]+\/[a-z0-9.+-]+$/.test(type)
  ) {
    res.writeHead(400).end();
    return;
  }
  const job = spawn(
    "docker",
    [
      "exec",
      "-i",
      url === "/objects"
        ? "admetos-local-vision-tests"
        : url === "/transcribe"
          ? "admetos-local-speech-tests"
          : "admetos-local-processor-tests",
      "python3",
      "-I",
      "-c",
      forward,
      url,
      type,
      ext,
      format,
    ],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const chunks = [];
  job.stdout.on("data", (c) => chunks.push(c));
  req.pipe(job.stdin);
  job.stdin.on("error", () => {});
  job.on("close", (code) => {
    const body = Buffer.concat(chunks);
    const mime =
      url === "/transcribe" || url === "/objects" || url === "/visual"
        ? "application/json"
        : format === "poster" || format === "photo"
          ? "image/webp"
          : url === "/text"
            ? "text/plain"
            : format === "paper" || url === "/searchable"
              ? "application/pdf"
              : "video/mp4";
    console.log(url, ext, code, body.length);
    res
      .writeHead(code === 0 ? 200 : 422, {
        "content-type": mime,
        "content-length": String(body.length),
        "x-files-length": String(body.length),
      })
      .end(body);
  });
});
worker.listen(8796, "127.0.0.1");
