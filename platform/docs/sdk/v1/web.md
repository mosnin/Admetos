# Sign in on the web

[Build an application](quickstart.md) · [Application protocol](protocol.md) · [Run a pilot](operations.md) · [Version history](versions.md)

Open the installed `field-notes` project and run `npm run demo:web`. Two browsers sign in as the same person. One changes the line spacing. Both can see the result. Signing out of the app closes one browser. A signed notice from Accounts ends the other. This exercise runs locally without a listener or an account.

## Use the generated site

`src/web.ts` exports `createWebsite`. It runs on the server and renders HTML with ordinary forms. Serve its six routes on **one dedicated HTTPS origin**, using a trusted request URL. Keep the service's discovery, MCP and webhook routes. Mount browser routes explicitly. Preserve each `Set-Cookie` header separately, including through the proxy. Do not cache private pages, redirects or error responses.

| Route | SDK method | What the host must do |
|---|---|---|
| `GET /` | `read` | Render the sign-in page when there is no current viewer. Escape output. Include the form proof only on the private page. |
| `POST /sign-in` | `begin` | Require same-origin intent. Forward the 303 and pending cookie. Use `expectedOrgId` when the host requires a particular workspace. |
| `GET /callback` | `finish` | Preserve the exact registered URL and query. Return the redirect and both cookies. Start over after a failed exchange. |
| `POST /layout` | `change` | Accept one bounded form, validate the choice and select the viewer's own preference using the verified workspace and person. |
| `POST /sign-out` | `end` | Check the browser and form proof. Clear the local handle and pending cookie. Do not claim that Accounts ended. |
| `POST /backchannel-logout` | `backchannel` | Accept only the registered server endpoint. Return the SDK response. Never depend on an arriving browser cookie here. |

The generated app uses `openid` alone for sign-in. A session grants no ability to dispatch a gateway tool, enroll a user or speak for an agent. The example changes a local preference. For a workspace edit use the appropriate verified API identity, [typed client](quickstart.md) and product policy. Keep the [agent review](approvals.md) separate.

## Bind the host

Register the manifest's exact callback and back-channel URL with Accounts. Complete installation and provision membership from a trusted source. Supply the confidential client settings and a product permission check. In this example every admitted person may read and edit **their own** preference. An absent permission or installation closes access.

```ts
import { webSessions, type WebSessionOptions } from "@admetos/sdk/web";
import { notes } from "./contract.js";
import { layoutKey, registry, type Host } from "./server.js";

type WebHost = Pick<Host, "store" | "permit"> &
  Pick<WebSessionOptions, "issuer" | "jwks" | "fetch" | "clientId" | "clientSecret">;

export function bindWeb({ permit, ...host }: WebHost) {
  return webSessions({
    ...host,
    manifest: notes.manifest,
    redirectUri: notes.manifest.auth.redirectUris[0]!,
    returnTo: new URL("/", notes.manifest.homepage).href,
    maxAgeMs: 600_000,
    current(tx, request) {
      const active = registry.authorize(tx, request);
      return active && permit(tx, request) === true ? active : null;
    },
  });
}
```

Choose the product's own issuer configuration on the server. The callback, logout endpoint and fixed return destination must be distinct. Set the site and API host to the same verified access rules when they share one store. Reject missing product policy. `current` has to return a live grant revision synchronously at issue and on each use. The SDK compares its installation id **and** revision. With `registry.authorize` the host also checks enrollment, member role, teams, membership version, token time and recorded signing key retirement. Keep this state up to date.

## Render and change one preference

The SDK gives a read callback a read-only view and a change callback a transaction on the session's owner. A missing or ended session yields `null` on an ordinary read. A change requires a valid browser, a same-origin POST and the per-handle form proof. The SDK checks current access before and after the synchronous work. A failed second check rolls it back. Perform any finer-grained authorization **inside** that transaction.

```ts
type Browser = ReturnType<typeof bindWeb>;

export function preference(web: Browser, request: Request) {
  return web.read(request, (tx, viewer) => {
    const { org, id } = viewer.principal;
    return {
      compact: tx.get(layoutKey(org.id, id)) === "compact",
      csrf: viewer.csrf(),
    };
  });
}

export function setPreference(web: Browser, request: Request, proof: string,
  value: string) {
  if (value !== "compact" && value !== "relaxed") throw new Error("Invalid spacing");
  return web.change(request, proof, (tx, viewer) => {
    const { org, id } = viewer.principal;
    tx.put(layoutKey(org.id, id), value);
  });
}
```

`src/web.ts` shows bounded parsing, duplicate field checks, output escaping, CSP and error handling. Browser POSTs must carry the exact `Origin` and, if present, `Sec-Fetch-Site: same-origin`. Keep `Referrer-Policy: same-origin` on the form page. Suppressing all referrers can cause a form to send a null origin. Never log request bodies, cookies, the callback query, form proofs, private views or token data. Keep the PKCE verifier, pending row and client secret out of front-end bundles.

A callback, form or logout response can be lost. Reopen the page to find the current state. Use a fresh authorization if necessary. Retrying an arbitrary change can repeat its effects. The local preference is a set operation. Financial or external effects need their own authorization, receipt and reconciliation design.

## Try the contract offline

The following code runs with the two examples above from `src/web-guide.ts`. It uses a synthetic person, consent choice and issuer. Leave the fixture and enrollment code out of deployed bundles. The generated `web-demo.mjs` exercises the complete site with two browsers.

```ts
import { MemberRole } from "@admetos/contracts";
import { webFixture } from "@admetos/conformance";
import { memoryStore } from "@admetos/sdk/storage";

const test = await webFixture(notes.manifest);
const store = memoryStore();
const { subject, org } = test.person;
store.transaction(tx => {
  registry.install(tx, {
    orgId: org.id, expectedRevision: 0,
    accountsId: "ins_example", scopes: ["context:read"],
  });
  if (!registry.enroll(tx, { orgId: org.id, userId: subject, role: MemberRole.parse(org.role) }))
    throw new Error("Fixture could not enroll the person");
});
const web = bindWeb({ ...test.options, store, permit: () => true });
const origin = new URL(notes.manifest.homepage).origin;
const first = await web.begin(new Request(origin + "/sign-in", {
  method: "POST", headers: { origin },
}), { expectedOrgId: org.id });
const pending = first.headers.getSetCookie()[0]!.split(";")[0]!;
const callback = test.authorize(first.headers.get("location")!);
const result = await web.finish(new Request(callback, { headers: { cookie: pending } }));
const cookie = result.headers.getSetCookie()
  .find(line => line.startsWith("__Host-admetos-" + notes.manifest.id + "-session="))!
  .split(";")[0]!;
const page = () => preference(web, new Request(origin + "/", { headers: { cookie } }));
const view = await page();
if (!view) throw new Error("No session");
await setPreference(web, new Request(origin + "/layout", {
  method: "POST", headers: { cookie, origin },
}), view.csrf, "compact");
if (!(await page())?.compact) throw new Error("Preference missing");
const ended = await web.backchannel(await test.logout());
if (ended.status !== 200 || await page()) throw new Error("Session still available");
```

## What ends access

A pending login lasts five minutes by default, ten at most. A new attempt replaces that browser's pending cookie. The callback consumes the matching attempt once before network I/O. It verifies the code exchange, issuer, nonce, app audience, client, scope, person, workspace, matching Accounts session and matching signing key. A rotation between signatures requires a fresh login. For a host that already owns session management, [`signIn`](protocol.md) remains the lower-level code exchange.

A browser session never renews. The owner stops accepting it at the **earliest** of the configured lifetime after issue, 15 minutes from access token issuance and either token's expiry. `maxAgeMs` can shorten the default to 1–900 seconds. Access checks use the server clock even before maintenance runs. A denied policy check can later succeed if the host restores permission under the same grant. Use permanent local invalidation for durable withdrawal.

| Situation | Result |
|---|---|
| A browser signs out | Delete that exact handle. Other handles remain independent. |
| Another login replaces the same browser | Retire the presented handle. On different owners, retirement can succeed and creation fail. The user may need to sign in again. |
| Accounts ends that sign-in | One verified end marker blocks every handle for that client, person and Accounts session, across workspaces. Other sign-ins continue. |
| The notice arrives before the callback commits | The same marker refuses the late callback. A repeated notice needs no second write. |
| The notice never arrives | Local state cannot distinguish an unseen end from an active session. Access can last until expiry or another local decision. Accounts sends on a best-effort basis. |

An end marker survives 930 seconds from local receipt. This covers a 900-second cap and 30 seconds of issuance skew. It requires stable owner clocks, no reuse of an ended Accounts session identifier and no further token issuance on that ended session. Verify those assumptions for the specific issuer. Stop accepting sessions if the clock or ownership guarantee fails. Products needing immediate global withdrawal need a live decision at the point of use.

## Place sessions without a global index

A pending attempt routes by its state. For a verified session, `webSessionHome` takes the app, issuer, client, subject and Accounts session id. The callback and notice know those same values. A workspace or individual browser handle alone cannot identify the group from the notice. One private 24-bit [home](geometry.md) routes the group. Exact keys keep groups that collide at that home separate. The cookie contains the routing bits and an opaque random handle. Treat the routing bits as an untrusted hint.

Start with one durable `AtomicStore`. A larger host can pass `store(home)` returning the single current synchronous store for that home. Keep this web namespace separate from record-owner moves. A product that spreads sessions must separately place its authorization and business data. A preference shared by several distinct sign-ins belongs on its own authoritative owner once the stores diverge. The generated site deliberately uses one store. Never copy a member directory to every home by default or silently route to another writer on failure.

Record session metadata and the end marker as private personal data. Budget for expiry at **each** active owner. Use `web.nextExpiry(tx)` with a local scheduler, then `web.clearExpired(store, 50)` to delete at most 50 due rows per pass. Keep scheduling while work remains. The generated site exposes `nextExpiry` and `sweep`. With [owner alarms](operations.md), notify one coordinator about all additional deadlines on its own store and cover every producer, including the back-channel endpoint. Schedule a fallback check, monitor backlog and rehearse restoring access state after a move. The ordinary record archive deliberately leaves browser state behind.

## Check the measurements

The [Node 22](evidence/web-node22.json) and [Node 24](evidence/web-node24.json) trials used signed authorization and logout messages and real SQLite files. Each tried one and eight stores, with 1, 8 and 128 handles for one Accounts session. One end cost **one indexed lookup and one write** in every case. A repeat after reopening cost one lookup. A subsequent refused read cost two lookups. All 274 handles per runtime lost access. Deleting expired rows still takes work proportional to the rows.

The independent [placement streams](evidence/web-independent.json) cover five and one million inputs each. The busiest of 4,096 equal prefix groups held 303 of a million distinct people and 301 of a million sign-ins by one person. Repeated requests on one exact session all stayed together. Rate limit those requests at the host. The census measures address distribution only.

From the kit root after `npm test`, run the following commands. Replace `web.json` with a new file name for each runtime. The `--full` comparison recomputes every address in Python. Omit that flag to use the retained independent result.

```sh
node checks/sdk-web.mjs field-notes > web.json
python3 -IBS checks/sdk-web.py --full web.json
```

Use `node checks/sdk-web-flow.mjs field-notes` to replay [eight access decisions](evidence/web-flow.json) for three browsers on one home. The script signs each case locally and emits only synthetic group names and outcomes.

For an optional [offline browser check](evidence/web-browser.json), run `node checks/sdk-web-browser.mjs field-notes` with an installed Playwright module and Chromium. Set `PLAYWRIGHT_MODULE` to the absolute module directory, `CHROMIUM_PATH` to the executable and `AXE_FILE` to a local axe-core script to include accessibility checks. The kit itself requires none of those browser tools.
