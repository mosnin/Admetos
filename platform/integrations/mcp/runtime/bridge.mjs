#!/usr/bin/env node
// Generated for one trusted gateway. No dynamic URL, shell, local listener,
// credential file, telemetry, retries, background refresh or additional package.
import { serveTransport } from "./frames.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const endpoint = "__ADMETOS_URL__";
export async function serve(input, output, credential, request = fetch) {
  if (!endpoint.startsWith("https://") || !/^amk_[A-Za-z0-9]{40}$/.test(credential ?? "")) {
    throw new Error("Install a configured package and set ADMETOS_ACCESS_KEY through your secret manager.");
  }
  const sensitive = [credential, Buffer.from(credential).toString("base64").replace(/=+$/, "")];
  return serveTransport(input, output, init => request(endpoint, {
    ...init, headers: { ...init.headers, authorization: "Bearer " + credential },
  }), sensitive);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  serve(process.stdin, process.stdout, process.env.ADMETOS_ACCESS_KEY).catch(() => {
    console.error("Admetos bridge unavailable. Check the package, ADMETOS_ACCESS_KEY and stdio.");
    process.exitCode = 1;
  });
}
