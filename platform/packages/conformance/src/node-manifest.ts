import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { guardedFetch, type PinnedFetch } from "@admetos/sdk/ssrf";

/** The TLS handshake still authenticates the URL host. Only the dial address is replaced. */
export function pinnedLookup(address: string): LookupFunction {
  const family = isIP(address);
  if (!family) throw new TypeError("Expected an IP address");
  return (_name, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

// One request per connection. Do not reuse a socket after a new resolution,
// use a proxy, forward credentials, follow redirects or accept compression.
const connect: PinnedFetch = (url, init, address) => new Promise((resolve, reject) => {
  const req = request(url, {
    agent: false, rejectUnauthorized: true, method: "GET", lookup: pinnedLookup(address), family: isIP(address),
    headers: { accept: "application/json", "accept-encoding": "identity" }, signal: init.signal ?? undefined,
    maxHeaderSize: 16 * 1024,
  }, (res) => {
    const status = res.statusCode ?? 0;
    if (status !== 200 || (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")) {
      res.destroy();
      if (status >= 201 && status <= 599) resolve(new Response(null, { status }));
      else reject(new Error("Invalid manifest response"));
      return;
    }
    const headers = new Headers();
    const length = res.headers["content-length"];
    if (length !== undefined) headers.set("content-length", length);
    resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }));
  });
  req.once("error", reject);
  req.end();
});

const get = guardedFetch(async (host) => (await lookup(host, { all: true })).map(({ address }) => address), connect);

export const manifestFetch: typeof fetch = async (input, init) => get(String(input), init);
