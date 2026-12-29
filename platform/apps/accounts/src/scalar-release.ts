import { canonicalJson, toolChanges, type AppManifest } from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import type { RegisteredApp } from "./clients.js";
import { clientAppMetadata } from "./apps.js";
import { shell } from "./dashboard.js";
import { list, machineScopes } from "./installations.js";
import { fetchManifestFrom, type ManifestFetcher } from "./operator.js";
import type { Db } from "./org.js";
import { esc, hidden } from "./pages.js";
import { button, callout, facts, formRow, group, input, panel, row, rows, view } from "./ui.js";
import { preview, scalarPath, type ScalarSite } from "./scalar-site.js";

// Guided review of the existing confidential client. The operator's
// server configuration determines which of the two independent clients
// can be reviewed. Only the normal Accounts registration path writes.
type Context = {
  site: ScalarSite | undefined;
  issuer: string;
  operator: string;
  owner: boolean;
  db: Db;
  network: ManifestFetcher;
  secret: string;
};
type Fields = Record<string, string>;
const digest = /^sha256:[a-f0-9]{64}$/;
const lifetime = 600_000;

type Client = {
  id: string;
  disabled?: boolean | null;
  name?: string | null;
  uri?: string | null;
  scopes: unknown;
  grantTypes: unknown;
  clientCredentialsScopes: unknown;
  redirectUris: unknown;
  postLogoutRedirectUris: unknown;
  metadata: unknown;
};
const scopes = ["openid", "profile", "email", "org:read", "events:publish", "events:subscribe",
  "events:read", "context:read", "context:write", "wallet:read", "wallet:charge", "research:read",
  "research:run", "catalog:call"];
const agentScopes = ["context:read", "context:write"];
const paths = new Map([
  ["contact", "/crm/{id}"], ["company", "/crm/entity/{id}"], ["deal", "/o/deal/{id}"],
  ["conversation", "/crm/{id}#conversations"], ["claim", "/o/claim/{id}"],
]);
const same = (a: string[], b: string[]) => canonicalJson([...a].sort()) === canonicalJson([...b].sort());

function belongsTo(site: ScalarSite, m: AppManifest) {
  return m.id === "scalar" && m.name === (site === preview ? "Scalar Preview" : "Scalar") &&
    m.homepage === site && m.publisher.firstParty && m.publisher.name === "Admetos" && m.publisher.url === site &&
    !m.auth.native && !m.opens.length && same(m.auth.scopes, scopes) && same(m.auth.agents?.scopes ?? [], agentScopes) &&
    same(m.auth.redirectUris, [site + "/api/auth/admetos/callback"]) &&
    same(m.auth.postLogoutRedirectUris, [site + "/"]) &&
    m.auth.backchannelLogoutUri === site + "/api/auth/admetos/backchannel-logout" &&
    m.mcp?.url === site + "/api/mcp/mcp" && m.mcp.tools.length > 0 &&
    same(m.objects.map(o => o.kind), [...paths.keys()]) && m.objects.every(o => o.url === site + paths.get(o.kind)) &&
    m.events.subscribes.length > 0 && m.events.subscribes.every(e => e.endpoint === site + "/api/webhooks/admetos");
}

function page(ctx: Context, answer: string, bodyHtml: string, status = 200) {
  const title = ctx.site === preview ? "Scalar Preview" : "Scalar";
  return shell(title, view({
    title, answer, back: { label: "Products", href: "/dashboard/products" },
    bodyHtml, stack: true,
  }), { current: "products", owner: ctx.owner, status, sensitive: true });
}

function failure(ctx: Context, message: string, status = 409) {
  return page(ctx, "Registration unchanged.", callout(esc(message), "bad") +
    `<a href="${scalarPath}">Start another review</a>`, status);
}

function values(items: string[]) {
  return items.map(v => esc(v).replaceAll(".", ".<wbr>").replaceAll("/", "/<wbr>")).join(", ");
}

function releaseFacts(ctx: Context) {
  return facts([
    { label: "Accounts issuer", valueHtml: values([ctx.issuer]) },
    { label: "Application", valueHtml: values([ctx.site!]) },
    { label: "Resource", valueHtml: "urn:admetos:app:scalar" },
  ]);
}

export function scalarSetup(ctx: Context, pin?: string) {
  if (!ctx.site) return failure(ctx, "Check this Accounts issuer and its Scalar preview settings.");
  if (pin !== undefined && !digest.test(pin)) return failure(ctx, "Use the SHA-256 value from the release checks.", 400);
  return page(ctx, "Verify the site and review its permissions before registering it.",
    panel({ id: "scalar-origin", label: "Registration target", bodyHtml: releaseFacts(ctx) +
      callout(ctx.site === preview
        ? "Use a separate Accounts database and preview project. No customer installation should be present."
        : "Use the reviewed production release. This client cannot be moved to the preview.") }) +
    panel({ id: "scalar-check", label: "Release check",
      bodyHtml: formRow({ action: scalarPath + "/review",
        fieldsHtml: input({ id: "digest", label: "Manifest digest", attrs:
          `name="scalarPin" value="${esc(pin ?? "")}" required pattern="sha256:[0-9a-f]{64}" autocomplete="off" spellcheck="false"` }),
        buttonHtml: button("Check release", "data-primary"),
      }),
      footHtml: "Use manifestDigest from the deployment report for this site." }));
}

async function proposal(ctx: Context, pin: string) {
  if (!ctx.site || !digest.test(pin)) return failure(ctx, "Check the site and manifest digest.", 400);
  const live = await fetchManifestFrom(ctx.site, ctx.network, pin);
  if (!live.ok) return failure(ctx, live.problem);
  const checked = checkManifest(live.json);
  if (!checked.ok || !belongsTo(ctx.site, checked.manifest))
    return failure(ctx, "The site, callback, scopes, webhook or product definition is outside the Scalar release profile.");
  const manifest = checked.manifest;
  // Select just the fields involved in the review, never client credentials.
  const clients = await ctx.db.findMany<Client>({
    model: "oauthClient",
    select: ["id", "disabled", "uri", "name", "scopes", "grantTypes", "clientCredentialsScopes",
      "redirectUris", "postLogoutRedirectUris", "metadata"],
    where: [{ field: "softwareId", value: "scalar" }, { field: "applicationType", value: "web" }],
    limit: 2,
  });
  const prior = clients[0];
  const meta = clientAppMetadata(prior?.metadata);
  if (clients.length > 1 || (prior && (prior.disabled || prior.uri !== ctx.site || meta?.appId !== "scalar" || !meta.firstParty)))
    return failure(ctx, "Resolve the existing client in Accounts. This review cannot enable, replace or move a client.");
  const changes = toolChanges(meta?.mcpTools ?? [], manifest.mcp!.tools);
  const current = !!prior && prior.name === manifest.name && !changes.length &&
    same(list(prior.scopes), scopes) && same(list(prior.clientCredentialsScopes), machineScopes(scopes)) &&
    same(list(prior.grantTypes), ["authorization_code", "client_credentials", "refresh_token"]) &&
    same(list(prior.redirectUris), manifest.auth.redirectUris) &&
    same(list(prior.postLogoutRedirectUris), manifest.auth.postLogoutRedirectUris) &&
    meta?.backchannelLogoutUri === manifest.auth.backchannelLogoutUri && meta?.mcpUrl === manifest.mcp?.url &&
    same(meta?.agentScopes ?? [], agentScopes) && !meta?.opens?.length &&
    same(meta?.subscribes ?? [], manifest.events.subscribes.map(s => s.filter)) &&
    canonicalJson(meta?.objects ?? []) === canonicalJson(manifest.objects);
  return { manifest, pin, prior, changes, current };
}


type Proposal = Exclude<Awaited<ReturnType<typeof proposal>>, Response>;
function acknowledgement(ctx: Context, draft: Proposal, until: number) {
  return makeSignature(canonicalJson({
    purpose: "scalar-release-review/1", operator: ctx.operator, issuer: ctx.issuer, site: ctx.site,
    digest: draft.pin, prior: draft.prior ?? null, until,
  }), ctx.secret);
}

function tools({ manifest, changes, prior }: Proposal) {
  const declared = manifest.mcp!.tools;
  const effects = [...new Set(declared.map(t => t.effect))].sort();
  const labels = { read: "Read", write: "Write", external: "External", destructive: "Destructive" };
  const byEffect = effects.map(effect => {
    const tools = declared.filter(t => t.effect === effect).sort((a,b) => a.name.localeCompare(b.name));
    return group({
      label: labels[effect] ?? effect, count: tools.length, open: false,
      rowsHtml: tools.map(t => row({
        title: t.name,
        metaHtml: [values(t.areas ?? []), t.irreversible ? "Irreversible" : ""],
      })).join(""),
    });
  }).join("");
  const diff = !prior || !changes.length ? "" : group({
    label: "Tool policy changes", count: changes.length, open: false,
    rowsHtml: changes.map(c => row({ title: c.tool, metaHtml: [
      esc(c.kind), esc(c.from?.effect ?? "absent") + " to " + esc(c.to?.effect ?? "absent"),
    ] })).join(""),
  });
  return panel({ id: "scalar-tools", label: "MCP tools (" + declared.length + ")", bodyHtml: diff + byEffect,
    footHtml: "Workspace administrators review new tool permissions separately." });
}

export async function reviewScalar(ctx: Context, f: Fields) {
  if (Object.keys(f).length !== 1 || !f.scalarPin) return failure(ctx, "Supply one release digest.", 400);
  const p = await proposal(ctx, f.scalarPin);
  if (p instanceof Response) return p;
  const { manifest: m, pin, prior, current } = p;
  const until = Date.now() + lifetime;
  const permission = facts([
    { label: "Sign in", valueHtml: values(m.auth.redirectUris) },
    { label: "Sign out", valueHtml: values([...m.auth.postLogoutRedirectUris, m.auth.backchannelLogoutUri!]) },
    { label: "Tool service", valueHtml: values([m.mcp!.url]) },
    { label: "Application scopes", valueHtml: values(m.auth.scopes) },
    { label: "Delegated scopes", valueHtml: values(m.auth.agents!.scopes) },
    { label: "Published events", valueHtml: values(m.events.publishes.map(e => e.type)) },
    { label: "Subscriptions", valueHtml: values(m.events.subscribes.map(e => e.filter)) },
    { label: "Webhook", valueHtml: values([m.events.subscribes[0]!.endpoint]) },
    { label: "Objects", valueHtml: values(m.objects.map(o => o.kind + " (" + o.is + ")")) },
  ]);
  const action = current
    ? callout("The registered settings match this release. Check the workspace installation and its granted permissions.")
    : formRow({
        action: "/operator/apps",
        hiddenHtml: hidden("scalarPin", pin) + hidden("until", String(until)) +
          hidden("approval", await acknowledgement(ctx, p, until)),
        fieldsHtml: '<label><input type="checkbox" name="confirmed" value="yes" required> I reviewed this release and its permissions.</label>',
        buttonHtml: button(prior ? "Update registration" : "Register Scalar", "data-primary"),
      });
  return page(ctx, current ? "Registration matches this release." : "Confirm within ten minutes. Accounts will check the release again.",
    panel({ id: "scalar-target", label: "Release", bodyHtml: releaseFacts(ctx) +
      facts([{ label: "Manifest", valueHtml: pin.match(/.{1,12}/g)!.join("<wbr>") }]) }) +
    panel({ id: "scalar-scopes", label: "Access requested", bodyHtml: permission }) + tools(p) +
    panel({ id: "scalar-action", label: "Registration", footHtml: prior
      ? "The current client and secret stay in place. Registration grants no new workspace permissions."
      : "Save the one-time client secret directly in Scalar’s server settings. Registration does not install the app.",
      bodyHtml: action }));
}

export async function confirmScalar(ctx: Context, f: Fields) {
  const until = Number(f.until);
  if (Object.keys(f).some(k => !["scalarPin", "until", "approval", "confirmed"].includes(k)) ||
    f.confirmed !== "yes" || !f.scalarPin || !f.approval || f.approval.length > 256 ||
    !Number.isSafeInteger(until) || until <= Date.now() || until > Date.now() + lifetime)
    return failure(ctx, "Review the current release and confirm the permissions.", 400);
  const p = await proposal(ctx, f.scalarPin);
  if (p instanceof Response) return p;
  if (p.current || until <= Date.now() || !constantTimeEqual(f.approval, await acknowledgement(ctx, p, until)))
    return failure(ctx, "The registration or the review changed. Check the release again.");
  return p.manifest;
}


export function scalarRegistered(ctx: Context, app: RegisteredApp) {
  const credentials = facts([
    { label: "ADMETOS_CLIENT_ID", valueHtml: '<code id="client-id">' + esc(app.clientId) + "</code>" },
    ...(app.clientSecret ? [
      { label: "ADMETOS_CLIENT_SECRET", valueHtml: '<code id="client-secret">' + esc(app.clientSecret) + "</code>" },
    ] : []),
  ]);
  return page(ctx, app.created ? "Scalar is registered on this issuer." : "Scalar registration updated.",
    panel({ id: "scalar-credentials", label: "Server settings",
      bodyHtml: callout(app.clientSecret
        ? "Save the one-time secret in the server settings for " + esc(ctx.site!) + ". This is the only time it appears."
        : "The existing secret is unchanged.") + credentials }) +
    panel({ id: "scalar-next", label: "Workspace access",
      bodyHtml: rows(row({ title: "Review installation", href: "/dashboard/products/scalar",
        metaHtml: ["Choose a workspace and review the permissions with its administrator."] }) +
        row({ title: "Installation guide", href: "https://docs.admetos.si/scalar/install" })) }));
}
