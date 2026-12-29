#!/usr/bin/env node
// Personal key adapter. Never forward arbitrary calls or accept an
// unguarded tools/list. The gateway rechecks every actual permission.
import { serveTransport } from "./frames.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ticketGuard } from "./ticket-guard.mjs";

const endpoint = "__ADMETOS_URL__";
const names = "__TICKET_NAMES__";
const guide = "__TICKET_SKILL__";

export async function serve(input, output, credential, request = fetch) {
  if (!endpoint.startsWith("https://") || !Array.isArray(names) || !guide.uri ||
      typeof credential !== "string" || !/^amk_[A-Za-z0-9]{40}$/.test(credential)) {
    throw Error("Use a generated ticketed client and provide ADMETOS_ACCESS_KEY through a secret manager.");
  }
  const sensitive = [credential, Buffer.from(credential).toString("base64").replace(/=+$/, "")];
  const post = ticketGuard({ names, guide }, init => request(endpoint, {
    ...init, headers: { ...init.headers, authorization: "Bearer " + credential },
  }), sensitive);
  return serveTransport(input, output, post, sensitive);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  serve(process.stdin, process.stdout, process.env.ADMETOS_ACCESS_KEY).catch(() => {
    console.error("Admetos Tickets is unavailable. Check the package, protected key and stdio.");
    process.exitCode = 1;
  });
}
