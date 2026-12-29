import type { Scope } from "@admetos/contracts";
import type { RegisteredApp } from "./clients.js";
import { shell } from "./dashboard.js";
import type { Db } from "./org.js";
import { catalog } from "./products.js";
import { pogglePath } from "./poggle-service.js";
import { esc, hidden } from "./pages.js";
import { button, callout, facts, formRow, panel, primaryLink, row, rows, stateWord, view } from "./ui.js";

export const signInPath = "/operator/apps/sign-in";

// Local allowlist. Only use the browser's final origin. A redirect on a logout POST
// can drop the body, and a different host can lose the app's login state cookie.
type Product = {
  id: string;
  name: string;
  origin: string;
  logout: string;
  setup: string;
};

export const signInApps: readonly Product[] = [
  { id: "govern", name: "Govern", origin: "https://www.govern.sh", logout: "/login",
    setup: "Set NEXT_PUBLIC_SITE_URL to the application origin. Confirm live mode, database access and AUTH_SECRET." },
  { id: "symbolic", name: "Symbolic", origin: "https://www.symbolic.sh", logout: "/sign-in",
    setup: "Set NEXT_PUBLIC_APP_URL on the web server and SITE_URL in Convex to the same application origin. Configure the client in both services." },
  { id: "glove", name: "Glove", origin: "https://www.glove.so", logout: "/",
    setup: "Set APP_URL to the application origin. Align NEXT_PUBLIC_APP_URL and check Convex session signing." },
  { id: "marketer", name: "Marketer", origin: "https://www.marketer.sh", logout: "/",
    setup: "Set NEXT_PUBLIC_SITE_URL to the application origin. Configure the client on both the web server and the API." },
  { id: "tellme", name: "TellMe", origin: "https://www.tellme.sh", logout: "/",
    setup: "Configure ADMETOS_SESSION_SECRET and Convex first. Changing NEXT_PUBLIC_AUTH_PROVIDER to admetos switches the login provider at build time. Verify recovery access before switching." },
];

// Keep every product visible as the catalog grows. An entry alone cannot authorize registration.
const preparation: Record<string, string> = {
  companyos: "Confirm the Convex callback address and logout delivery.",
  stored: "Confirm the callback handler and return address after logout.",
  cadre: "Restore the application manifest.",
};
const pending = catalog.filter(product => product.id !== "poggle" && !signInApps.some(app => app.id === product.id));

export function signInManifest(app: Product) {
  const scopes: Scope[] = ["openid", "profile", "email", "org:read"];
  if (app.id === "tellme") scopes.push("offline_access");
  return {
    manifestVersion: 1, id: app.id, name: app.name, homepage: app.origin,
    description: "Sign in to " + app.name + " with an Admetos account and a chosen workspace.",
    publisher: { name: "Admetos", url: app.origin, firstParty: false },
    auth: {
      redirectUris: [app.origin + "/api/auth/admetos/callback"],
      postLogoutRedirectUris: [app.origin + app.logout],
      backchannelLogoutUri: app.origin + "/api/auth/admetos/backchannel-logout",
      scopes,
    },
  };
}

type Client = { softwareId: string; disabled?: boolean; redirectUris: string[] };

function setupPanel(app: Product, issuer: string, result?: RegisteredApp) {
  const value = (id: string, value?: string) => value ? `<code id="${id}">${esc(value)}</code>` : "Provided at registration";
  return panel({ id: "setup", label: "Server configuration", bodyHtml:
    (result ? callout("Save the secret in the application’s private settings now. It appears only once.", "warn") : "") +
    facts([
      { label: "ADMETOS_ISSUER", valueHtml: esc(issuer) },
      { label: "ADMETOS_CLIENT_ID", valueHtml: value("client-id", result?.clientId) },
      { label: "ADMETOS_CLIENT_SECRET", valueHtml: value("client-secret", result?.clientSecret) },
    ]), footHtml: esc(app.setup) });
}

function details(app: Product, client: Client | undefined, issuer: string, result?: RegisteredApp) {
  const { auth } = signInManifest(app);
  const callback = auth.redirectUris[0]!;
  const status = result ? "Client created. Finish setup in " + app.name + "."
    : client?.disabled ? "Registration disabled. Check the existing client."
    : client && !client.redirectUris.includes(callback) ? "The registered callback differs. Review the existing client before changing it."
    : client ? "Client registered. Confirm the application settings and test sign in."
    : "Check the application origin and all three return addresses before registering.";
  const create = !result && !client ? formRow({
    action: "/operator/apps", hiddenHtml: hidden("preset", app.id),
    fieldsHtml: '<label><input type="checkbox" name="confirmed" value="yes" required> I verified these addresses in the application.</label>',
    buttonHtml: button("Register " + app.name, "data-primary"),
  }) : "";
  return view({
    title: app.name + " sign in", answer: status, stack: true,
    back: { href: signInPath, label: "Application sign in" },
    bodyHtml: (result ? setupPanel(app, issuer, result) : "") +
      panel({ id: "addresses", label: "Application addresses", bodyHtml: facts([
        { label: "Origin", valueHtml: esc(app.origin) },
        { label: "Callback", valueHtml: esc(callback) },
        { label: "After logout", valueHtml: esc(auth.postLogoutRedirectUris[0]!) },
        { label: "Logout delivery", valueHtml: esc(auth.backchannelLogoutUri) },
        { label: "Requested scopes", valueHtml: esc(auth.scopes.join(" ")) },
      ]), footHtml: "Each user consents and selects a workspace. Registration grants no agent permissions and installs no tools." }) +
      (result ? "" : setupPanel(app, issuer)) +
      panel({ id: "verify", label: "Verify in the application", bodyHtml: rows(
        row({ title: "Sign in with Admetos", metaHtml: ["Check that the existing account opens in the selected workspace."] }) +
        row({ title: "Open another application", metaHtml: ["Verify the same account opens without a second password."] }) +
        row({ title: "Sign out of Admetos", metaHtml: ["Reopen both applications and confirm they require sign in."] })
      ), ...(create ? { footHtml: create } : {}) }),
  });
}

export async function signInAppsPage(db: Db, owner: boolean, issuer: string, id?: string, result?: RegisteredApp) {
  const registered = result ? [] : await db.findMany<Client>({
    model: "oauthClient", select: ["softwareId", "disabled", "redirectUris"],
    where: [{ field: "applicationType", value: "web" },
      { field: "softwareId", operator: "in", value: catalog.map(app => app.id) }],
  });
  const clientFor = (app: { id: string }) => registered.find(c => c.softwareId === app.id);
  const app = signInApps.find(item => item.id === id);
  const title = "Application sign in";
  if (id !== undefined && !app) return shell(title, callout("Unknown application."), { owner, admin: owner, status: 404 });
  const content = app ? details(app, clientFor(app), issuer, result) : view({
    title, stack: true,
    back: owner ? { label: "Administration", href: "/admin" } : { label: "My account", href: "/account" },
    answer: "Review each client, configure its server, then test sign in and logout in the app.",
    actionHtml: primaryLink("Register another app", "/operator/apps"),
    bodyHtml: panel({ id: "clients", label: "Application clients", note: String(signInApps.length), bodyHtml: rows(signInApps.map(item => {
      const client = clientFor(item);
      return row({ title: item.name, href: signInPath + "?app=" + item.id, metaHtml: [esc(new URL(item.origin).hostname)],
        valueHtml: client?.disabled ? stateWord("Disabled", "warn") : client ? stateWord("Registered") : stateWord("Review", "accent") });
    }).join("")) }) +
    panel({ id: "service-apps", label: "Product services", bodyHtml: rows(
      row({ title: "Poggle", href: pogglePath, metaHtml: ["Separate browser sign-in and service registration"],
        valueHtml: stateWord("Review", "accent") }),
    ) }) +
    panel({ id: "pending", label: "Needs preparation", note: String(pending.length), bodyHtml: rows(pending.map(item => {
      const client = clientFor(item);
      const note = client ? "Review the existing client and test sign in." :
        preparation[item.id] ?? "Confirm the production sign in and logout routes.";
      return row({ title: item.name, metaHtml: [esc(note)], ...(client ? { valueHtml: stateWord(client.disabled ? "Disabled" : "Registered") } : {}) });
    }).join("")) }),
  });
  return shell(title, content, { owner, admin: owner });
}
