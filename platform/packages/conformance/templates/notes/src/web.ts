// A small server-rendered product page. Mount only these routes, on the registered HTTPS origin.
import { ADMETOS_ISSUER } from "@admetos/contracts";
import { SECURITY_HEADERS } from "@admetos/sdk/headers";
import { AdmetosError, readUtf8 } from "@admetos/sdk/http";
import { webSessions, type WebSessionOptions, type WebViewer } from "@admetos/sdk/web";
import { notes } from "./contract.js";
import { layoutKey, registry, type Host } from "./server.js";

const origin = new URL(notes.manifest.homepage).origin;
const root = origin + "/";
const callback = notes.manifest.auth.redirectUris[0]!;
const common = { ...SECURITY_HEADERS, "cache-control": "private, no-store" };
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const name = escape(notes.manifest.name);
const key = ({ principal }: WebViewer) => layoutKey(principal.org.id, principal.id);

type Website = Pick<WebSessionOptions, "issuer" | "jwks" | "fetch" | "clientId" | "clientSecret"> & Pick<Host, "store" | "permit">;

export function createWebsite({ permit, ...host }: Website) {
  const issuer = new URL(host.issuer ?? ADMETOS_ISSUER).origin;
  const sessions = webSessions({
    ...host, manifest: notes.manifest, redirectUri: callback, returnTo: root,
    current(tx, request) {
      // Only a currently enrolled person may see or change their own reading preference.
      const grant = registry.authorize(tx, request);
      return grant && permit(tx, request) === true ? grant : null;
    },
  });

  function page(title: string, body: string, status = 200, login = false) {
    const nonce = crypto.randomUUID();
    // A no-referrer form can omit its Origin. Only the login form may redirect to Accounts.
    const policy = `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'nonce-${nonce}'; form-action 'self'${login ? " " + issuer : ""}`;
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title} · ${name}</title>
      <meta name="viewport" content="width=device-width,initial-scale=1"><style nonce="${nonce}">${style}</style>
      <main><header><i aria-hidden="true"></i>${name}</header>${body}</main></html>`, {
      status, headers: { ...common, "content-type": "text/html; charset=utf-8",
        "content-security-policy": policy, "referrer-policy": "same-origin" },
    });
  }

  async function home(req: Request) {
    const result = await sessions.read(req, (tx, viewer) => ({ viewer, compact: tx.get(key(viewer)) === "compact" }));
    if (!result) return page("Sign in", `<h1>Sign in to your workspace</h1>
      <p>Choose how you read notes in this workspace. Use your Admetos account to continue.</p>
      <form method="post" action="/sign-in"><button>Continue with Admetos</button></form>`, 200, true);
    const { viewer, compact } = result;
    const proof = `<input type="hidden" name="csrf" value="${escape(viewer.csrf())}">`;
    return page("Reading preferences", `<h1>Reading preferences</h1>
      <p>Workspace <strong>${escape(viewer.principal.org.slug)}</strong> · ${escape(viewer.principal.role)}</p>
      <figure class="${compact ? "compact" : ""}"><figcaption>Reading sample</figcaption>
        <blockquote>We counted seven herons on the east bank. A little after sunrise, the tide came in and covered their tracks.</blockquote>
      </figure>
      <form method="post" action="/layout">${proof}<fieldset><legend>Line spacing</legend>
        <label><input type="radio" name="layout" value="relaxed"${compact ? "" : " checked"}> Relaxed</label>
        <label><input type="radio" name="layout" value="compact"${compact ? " checked" : ""}> Compact</label>
      </fieldset><button>Save preference</button></form>
      <form method="post" action="/sign-out">${proof}<button class="exit">Sign out of ${name}</button></form>`);
  }

  async function fetch(request: Request): Promise<Response> {
    try {
      const { url, method } = request;
      const target = new URL(url);
      if (url === notes.manifest.auth.backchannelLogoutUri) return await sessions.backchannel(request);
      if (method === "GET" && url === root) return await home(request);
      if (method === "GET" && target.origin + target.pathname === callback) return await sessions.finish(request);
      if (method === "POST" && url === origin + "/sign-in") return await sessions.begin(request);
      if (method === "POST" && (url === origin + "/layout" || url === origin + "/sign-out")) {
        if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
          return new Response(null, { status: 415, headers: common });
        }
        const fields = new URLSearchParams(await readUtf8(request, 1024, request.signal));
        const proofs = fields.getAll("csrf"), csrf = proofs.length === 1 ? proofs[0]! : "";
        if (url === origin + "/sign-out") return await sessions.end(request, csrf);
        const value = fields.get("layout");
        if (fields.size !== 2 || (value !== "relaxed" && value !== "compact")) throw new AdmetosError("invalid_argument");
        await sessions.change(request, csrf, (tx, viewer) => tx.put(key(viewer), value));
        return new Response(null, { status: 303, headers: { ...common, location: root } });
      }
      return new Response(null, { status: 404, headers: common });
    } catch (error) {
      const status = error instanceof AdmetosError && ["invalid_argument", "payload_too_large", "invalid_response"].includes(error.code)
        ? 400 : error instanceof AdmetosError && ["unauthenticated", "forbidden"].includes(error.code) ? 403 : 503;
      return page("Request unavailable", `<h1>We couldn’t finish this request</h1>
        <p>Check your workspace access and try again.</p><a href="/">Return to ${name}</a>`, status);
    }
  }

  return { fetch, nextExpiry: sessions.nextExpiry, sweep: (limit = 100) => sessions.clearExpired(host.store, limit), forget: sessions.forget };
}

const style = `
*{box-sizing:border-box}body{margin:0;background:#f6f6f1;color:#202d27;font:1rem/1.5 system-ui,sans-serif}
main{max-width:35rem;padding:clamp(1.4rem,5vw,3.5rem);margin:clamp(1rem,7vh,6rem) auto;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:.7rem;font-weight:650;margin-bottom:2.5rem}
i{width:1.5rem;height:1.9rem;border-radius:.14rem .32rem .32rem .14rem;background:linear-gradient(90deg,#235945 18%,#f6f6f1 18% 22%,#235945 22%)}
h1{font:normal clamp(2.2rem,7vw,3rem)/1.09 Georgia,serif;letter-spacing:-.037em;margin:0}
p{color:#48564e;margin:.9rem 0 1.8rem}figure{margin:0 0 1.4rem;padding:1.25rem;background:#fff;border-left:3px solid #97b69d}
figcaption{color:#395946;font-size:.8rem;font-weight:650}blockquote{font:1.18rem/1.8 Georgia,serif;margin:.4rem 0 0}
.compact blockquote{line-height:1.42}fieldset{padding:0;border:0;margin:0 0 1rem}legend{padding:0;font-weight:600}
label{display:inline-flex;gap:.3rem;align-items:center;padding:.75rem 1rem .75rem 0;cursor:pointer}
input{accent-color:#235945;margin:0;width:1.1rem;height:1.1rem}
button{border:0;border-radius:.45rem;padding:.8rem 1.15rem;background:#235945;color:white;font:600 .98rem/1.4 system-ui;cursor:pointer;overflow-wrap:anywhere;max-width:100%}
button:hover{background:#133b2c}.exit,a{color:#235945;text-decoration:underline;text-underline-offset:.23em}
.exit,.exit:hover{font-weight:500;background:transparent;padding-left:0;margin-top:.7rem}
:focus-visible{outline:3px solid #955607;outline-offset:4px}
`;
