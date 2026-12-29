// Test-only dependencies for the bundled OAuth stdio host. The parent
// owns a local Accounts instance, a test browser and the gateway. No
// credentials or browser address are taken from the environment.
import { pathToFileURL } from "node:url";
const [bundle, address, ...argv] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(address)) throw new Error("Expected test fixture");
const { run } = await import(pathToFileURL(bundle));
const call = (path, data, signal) => fetch(address + path, {
  method: "POST", redirect: "manual", credentials: "omit", body: JSON.stringify(data), signal,
});
try {
  const status = await run(argv, {
    async fetch(input, init) {
      const req = new Request(input, init);
      const reply = await call("/request", {
        url: req.url, method: req.method, headers: [...req.headers],
        redirect: req.redirect, credentials: req.credentials, body: await req.text(),
      }, req.signal);
      return new Response(reply.body, { headers: reply.headers, status: reply.status });
    },
    async open(url) {
      const response = await call("/consent", { url }, AbortSignal.timeout(10_000));
      if (response.status !== 204) throw new Error("Local consent failed");
    },
  });
  if (status === 2) process.exitCode = 2;
} catch (error) {
  console.error("Local stdio fixture stopped during", error.stage ?? "startup");
  process.exitCode = 1;
}
