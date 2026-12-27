import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { once } from "node:events";

const ip = "127.0.0.1";
const path = "/oauth/callback";

function respond(res, status, message) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8", connection: "close",
    "cache-control": "no-store", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
  });
  res.end(message);
}

// Launch only the verified authorization endpoint. No shell, commands
// from a profile, request URL on stdout, authorization code or token.
export function systemBrowser(url) {
  const args = process.platform === "darwin" ? ["/usr/bin/open", url]
    : process.platform === "linux" ? ["/usr/bin/xdg-open", url]
    : process.platform === "win32" ? [join(process.env.SystemRoot || "C:\\Windows", "System32", "rundll32.exe"),
      "url.dll,FileProtocolHandler", url] : null;
  if (!args) throw new Error("A supported desktop browser is required");
  const env = {};
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "HOME", "LANG", "PATH",
    "XDG_CURRENT_DESKTOP", "XDG_RUNTIME_DIR", "XAUTHORITY", "USERPROFILE", "SystemRoot", "LOCALAPPDATA", "TEMP"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const browser = spawn(args[0], args.slice(1), { shell: false, stdio: "ignore", windowsHide: true, env });
  // Some desktop launchers wait for the browser to close. Authorization
  // completes independently. A failing launcher ends the wait immediately.
  browser.unref();
  return new Promise((accept, reject) => {
    const fail = () => reject(new Error("Could not open the system browser"));
    browser.once("error", fail);
    browser.once("exit", code => code === 0 ? accept() : fail());
  });
}

/** One RFC 8252 loopback return. The socket belongs to this process
 * before registration or sign-in. Close it before serving any tool. */
export async function callback(issuer, port, launch) {
  let pending;
  let address;
  const server = createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 5000, requestTimeout: 10_000 }, (req, res) => {
    if (!pending || req.socket.remoteAddress !== ip || req.headers.host !== address.host ||
        req.method !== "GET" || !req.url?.startsWith(path + "?") || req.headers["transfer-encoding"] ||
        Number(req.headers["content-length"] ?? 0) !== 0) return respond(res, 404, "Not available.");
    let url;
    try { url = new URL(req.url, address); }
    catch { return respond(res, 400, "Invalid address."); }
    const p = url.searchParams;
    if (url.origin !== address.origin || url.pathname !== path || url.hash || p.getAll("state").length !== 1 ||
        p.get("state") !== pending.state || p.getAll("iss").length > 1 || (p.has("iss") && p.get("iss") !== issuer) ||
        ["access_token", "id_token", "refresh_token"].some(key => p.has(key)) ||
        (p.has("error") && (p.has("code") || p.getAll("error").length !== 1))) {
      return respond(res, 400, "Return to the original sign-in window.");
    }
    if (!p.has("error") && (p.getAll("iss").length !== 1 || p.getAll("code").length !== 1 || !p.get("code"))) {
      return respond(res, 400, "The sign-in response is incomplete.");
    }
    const { done, stop } = pending;
    pending = undefined;
    res.once("finish", () => done(url.href));
    res.once("close", () => { if (!res.writableFinished) stop(); });
    return respond(res, 200, p.has("error") ? "Sign-in cancelled. Return to your client." :
      "Return to your client to check whether sign-in succeeded. You can close this tab.");
  });
  server.maxConnections = 8;
  server.maxHeadersCount = 64;
  server.maxRequestsPerSocket = 1;
  server.listen({ host: ip, port, exclusive: true });
  await once(server, "listening");
  address = new URL(`http://${ip}:${server.address().port}${path}`);
  let used = false;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections();
    pending?.stop();
  }
  server.on("error", close);
  return {
    redirectUri: address.href,
    authorize({ url, redirectUri, signal }) {
      const auth = new URL(url);
      const state = auth.searchParams.get("state");
      if (closed || used || !launch || !state || auth.searchParams.getAll("state").length !== 1 ||
          auth.searchParams.getAll("redirect_uri").length !== 1 || auth.origin !== issuer || auth.pathname !== "/oauth2/authorize" ||
          auth.username || auth.password || auth.hash || redirectUri !== address.href ||
          auth.searchParams.get("redirect_uri") !== address.href) throw new Error("Unexpected authorization request");
      used = true;
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const end = () => { pending = undefined; signal.removeEventListener("abort", stop); close(); };
        const stop = () => { end(); reject(new Error("Sign-in cancelled")); };
        signal.addEventListener("abort", stop, { once: true });
        pending = { state, stop, done: value => { end(); resolve(value); } };
        Promise.resolve().then(() => { if (!closed) return launch(url); }).catch(stop);
      });
    },
    close,
  };
}
