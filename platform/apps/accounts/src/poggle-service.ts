import { canonicalJson, toolChanges, type AppManifest } from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import { clientAppMetadata } from "./apps.js";
import type { RegisteredApp } from "./clients.js";
import { shell } from "./dashboard.js";
import { list, machineScopes } from "./installations.js";
import { fetchManifestFrom, type ManifestFetcher } from "./operator.js";
import type { Db } from "./org.js";
import { esc, hidden } from "./pages.js";
import { button, callout, facts, formRow, group, panel, row, rows, stateWord, view } from "./ui.js";

// A guided path for the confidential product registration. The public browser
// client belongs to the Poggle sign-in service. Neither client is an installation.
export const pogglePath = "/operator/apps?product=poggle";
const origin = "https://poggle.admetos.si";
const setup = origin + "/app/settings/activation";
const pin = /^[0-9a-f]{64}$/;
const lifetime = 10 * 60_000;
type Field = Record<string, string>;
type Client = {
  id: string;
  disabled?: boolean | null;
  uri?: string | null;
  scopes: unknown;
  grantTypes: unknown;
  clientCredentialsScopes: unknown;
  redirectUris: unknown;
  postLogoutRedirectUris: unknown;
  metadata: unknown;
};

async function lookup(db: Db) {
  const matches = await db.findMany<Client>({
    model: "oauthClient",
    select: [
      "id",
      "disabled",
      "uri",
      "grantTypes",
      "scopes",
      "clientCredentialsScopes",
      "redirectUris",
      "postLogoutRedirectUris",
      "metadata",
    ],
    where: [
      { field: "softwareId", value: "poggle" },
      { field: "applicationType", value: "web" },
    ],
    limit: 2,
  });
  const client = matches[0];
  const meta = clientAppMetadata(client?.metadata);
  const blocked =
    matches.length > 1
      ? "More than one service client was found."
      : client?.disabled
        ? "The service client is disabled."
        : client && (client.uri !== origin || meta?.appId !== "poggle" || !meta.firstParty)
          ? "The existing registration has a different origin or identity."
          : "";
  return { client, meta, blocked };
}
type State = Awaited<ReturnType<typeof lookup>>;

const same = (a: string[], b: string[]) => canonicalJson([...a].sort()) === canonicalJson([...b].sort());
const delegated = ["context:read", "context:write"];
const scopes = ["openid", "offline_access", "org:read", ...delegated, "events:read", "events:publish"];

// Keep the guided review limited to the known Admetos product. New grants,
// origins, subscriptions and identity changes require a separate operator review.
function compatible(m: AppManifest) {
  if (
    m.id !== "poggle" ||
    m.name !== "Poggle" ||
    !m.publisher.firstParty ||
    m.publisher.url !== "https://admetos.si" ||
    m.homepage !== origin ||
    m.mcp?.url !== origin + "/api/mcp" ||
    !m.mcp.tools.length ||
    m.auth.native ||
    m.auth.backchannelLogoutUri ||
    m.opens.length ||
    m.events.subscribes.length ||
    !same(m.auth.scopes, scopes) ||
    !same(m.auth.agents?.scopes ?? [], delegated) ||
    !same(m.auth.redirectUris, [origin + "/auth/callback"]) ||
    !same(m.auth.postLogoutRedirectUris, [origin + "/"]) ||
    !same(
      m.events.publishes.map((e) => e.type),
      ["com.admetos.poggle.verification.passed", "com.admetos.poggle.verification.failed"],
    ) ||
    !same(
      m.objects.map((o) => o.kind),
      ["project", "task", "note", "proposal", "run"],
    ) ||
    !m.objects.every((o) => o.url.startsWith(origin + "/app/"))
  )
    return false;
  return (
    m.mcp.tools.every((t) => t.output === "untrusted" && (t.effect === "read" || t.effect === "write")) &&
    new Set(m.mcp.tools.map((t) => t.name)).size === m.mcp.tools.length
  );
}

function compare({ client, meta }: State, m: AppManifest) {
  const tools = toolChanges(meta?.mcpTools ?? [], m.mcp!.tools);
  const differences = [
    [client?.uri === m.homepage, "Origin"],
    [
      same(list(client?.redirectUris), m.auth.redirectUris) &&
        same(list(client?.postLogoutRedirectUris), m.auth.postLogoutRedirectUris),
      "Return addresses",
    ],
    [same(list(client?.scopes), m.auth.scopes), "Declared scopes"],
    [
      same(list(client?.grantTypes), ["authorization_code", "refresh_token", "client_credentials"]) &&
        same(list(client?.clientCredentialsScopes), machineScopes(m.auth.scopes)),
      "Machine grants",
    ],
    [same(meta?.agentScopes ?? [], m.auth.agents?.scopes ?? []), "Agent scopes"],
    [canonicalJson(meta?.objects ?? []) === canonicalJson(m.objects), "Object types"],
    [meta?.mcpUrl === m.mcp!.url, "MCP endpoint"],
    [tools.length === 0, "Tool policies"],
  ] as const;
  const changed = differences.filter(([ok]) => !ok).map(([, label]) => label);
  return { changed, tools };
}

function render(owner: boolean, answer: string, bodyHtml: string, status = 200) {
  return shell(
    "Poggle service",
    view({
      title: "Poggle service",
      answer,
      stack: true,
      back: { href: "/operator/apps/sign-in", label: "Application sign in" },
      bodyHtml,
    }),
    { owner, admin: owner, status, sensitive: true },
  );
}
function failure(owner: boolean, reason: string, status = 409) {
  return render(
    owner,
    "Registration stopped",
    callout(esc(reason), "warn") +
      panel({
        id: "next",
        label: "Next steps",
        bodyHtml: rows(
          row({
            title: "Check service access",
            href: setup,
            metaHtml: ["Return to Poggle for the current manifest fingerprint."],
          }) + row({ title: "Open the operator guide", href: "https://docs.admetos.si/poggle/activation" }),
        ),
      }),
    status,
  );
}
const fingerprint = (id: string) => '<code id="manifest-fingerprint">' + esc(id) + "</code>";
const steps = (registered: boolean) =>
  panel({
    id: "steps",
    label: "After registration",
    bodyHtml: rows(
      row({
        title: "Configure the private Worker",
        metaHtml: [
          "Only admetos-poggle-access uses POGGLE_CLIENT_ID and POGGLE_CLIENT_SECRET. Keep the browser registration in place.",
        ],
      }) +
        row({
          title: "Review workspace access",
          href: registered ? "/install?app=poggle" : "/dashboard/products/poggle",
          metaHtml: ["Each workspace owner or admin chooses whether to install Poggle."],
        }) +
        row({
          title: "Check the connection",
          href: setup,
          metaHtml: ["Check each required scope in Service access and verify each runner’s project grant."],
        }),
    ),
  });

export async function poggleServicePage(db: Db, owner: boolean, expected?: string) {
  if (expected !== undefined && !pin.test(expected)) return failure(owner, "Open a new review from Poggle.", 400);
  const { client, blocked } = await lookup(db);
  if (blocked) return failure(owner, blocked);
  const label = client ? "Registered" : "Registration required";
  return render(
    owner,
    "Review the service client for shared projects. Browser sign-in is managed separately.",
    panel({
      id: "service",
      label: "Admetos Accounts",
      bodyHtml: facts([
        { label: "Service client", valueHtml: stateWord(label, client ? "neutral" : "accent") },
        { label: "Origin", valueHtml: esc(origin) },
        ...(expected ? [{ label: "Expected fingerprint", valueHtml: fingerprint(expected) }] : []),
      ]),
      footHtml: formRow({
        action: "/operator/apps/review",
        hiddenHtml: hidden("guided", "poggle") + hidden("pin", expected),
        fieldsHtml: "",
        buttonHtml: button("Review live manifest", "data-primary"),
      }),
    }) + steps(!!client),
  );
}

type Context = { db: Db; owner: boolean; operator: string; secret: string; network: ManifestFetcher };
type Proposal = { state: State; manifest: AppManifest; digest: string; document: string };
async function proposed(ctx: Context, expected?: string): Promise<Proposal | Response> {
  const { owner } = ctx;
  if (expected !== undefined && !pin.test(expected)) return failure(owner, "Invalid fingerprint.", 400);
  const fetched = await fetchManifestFrom(origin, ctx.network);
  if (!fetched.ok)
    return failure(owner, "Admetos could not read the live Poggle manifest. Try again when the product is available.", 503);
  const verified = checkManifest(fetched.json);
  if (!verified.ok || !compatible(verified.manifest))
    return failure(owner, "This manifest does not match the supported Poggle service. Review the product configuration.");
  // Bind the original wire document, including fields with schema defaults.
  const document = canonicalJson(fetched.json);
  const bytes = new TextEncoder().encode(document);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (expected !== undefined && expected !== digest)
    return failure(owner, "The live manifest changed. Compare it with the release in Service access.");
  const state = await lookup(ctx.db);
  if (state.blocked) return failure(owner, state.blocked);
  return { state, manifest: verified.manifest, digest, document };
}

async function seal(ctx: Context, proposal: Proposal, until: number) {
  // This is a short-lived acknowledgement of what the operator saw. Final
  // submission still requires a verified operator, origin and a fresh read.
  return makeSignature(
    canonicalJson({
      purpose: "poggle-service-review/1",
      operator: ctx.operator,
      digest: proposal.digest,
      prior: proposal.state.client ?? null,
      until,
    }),
    ctx.secret,
  );
}

function formIssue(f: Field, keys: string[]) {
  return f.guided !== "poggle" || Object.keys(f).some((k) => !keys.includes(k));
}
export async function reviewPoggle(ctx: Context, f: Field) {
  if (formIssue(f, ["guided", "pin"])) return failure(ctx.owner, "Open the service review again.", 400);
  const review = await proposed(ctx, f.pin);
  if (review instanceof Response) return review;
  const { manifest: m, digest, state } = review;
  const { changed, tools } = compare(state, m);
  const until = Date.now() + lifetime;
  const changes = state.client ? (changed.length ? "Update required" : "Matches") : "New registration";
  const confirm = changed.length
    ? formRow({
        action: "/operator/apps",
        hiddenHtml:
          hidden("guided", "poggle") +
          hidden("pin", digest) +
          hidden("until", String(until)) +
          hidden("approval", await seal(ctx, review, until)),
        fieldsHtml:
          '<label><input type="checkbox" name="confirmed" value="yes" required> I reviewed the addresses, scopes and tools.</label>',
        buttonHtml: button(state.client ? "Update Poggle" : "Register Poggle", "data-primary"),
      })
    : "";
  const toolList = m.mcp!.tools;
  const toolRows =
    toolList
      .map((t) => {
        const delta = tools.find((c) => c.tool === t.name);
        const records = t.cardinality?.records;
        const limit = typeof records === "number" ? [records + " record" + (records === 1 ? "" : "s")] : [];
        return row({
          title: t.name,
          valueHtml: stateWord(
            t.effect === "read" ? "Read" : t.irreversible ? "Irreversible" : "Write",
            t.irreversible ? "warn" : "neutral",
          ),
          metaHtml: [...limit, ...(state.client && delta ? [esc(delta.kind)] : [])],
        });
      })
      .join("") +
    tools
      .filter((t) => t.kind === "removed")
      .map((t) => row({ title: t.tool, valueHtml: stateWord("Removed", "warn") }))
      .join("");
  const pages =
    panel({
      id: "release",
      label: "Live manifest",
      bodyHtml: facts([
        { label: "Service client", valueHtml: stateWord(changes, changed.length ? "accent" : "good") },
        ...(state.client && changed.length ? [{ label: "Changes", valueHtml: esc(changed.join(", ")) }] : []),
        { label: "Origin", valueHtml: esc(m.homepage) },
        { label: "Callback", valueHtml: esc(m.auth.redirectUris[0]!) },
        { label: "After logout", valueHtml: esc(m.auth.postLogoutRedirectUris[0]!) },
        { label: "MCP endpoint", valueHtml: esc(m.mcp!.url) },
        { label: f.pin ? "Matched fingerprint" : "Fingerprint", valueHtml: fingerprint(digest) },
      ]),
    }) +
    panel({
      id: "authority",
      label: "Permissions",
      bodyHtml:
        facts([
          { label: "Requested", valueHtml: esc(m.auth.scopes.join(", ")) },
          { label: "Service", valueHtml: esc(machineScopes(m.auth.scopes).join(", ")) },
          { label: "Delegated", valueHtml: esc(m.auth.agents!.scopes.join(", ")) },
          { label: "Objects", valueHtml: esc(m.objects.map((o) => o.kind).join(", ")) },
          { label: "Events", valueHtml: esc(m.events.publishes.map((p) => p.type).join(", ")) },
        ]) +
        group({ label: "MCP tools", count: toolList.length, rowsHtml: toolRows, open: true }) +
        group({
          label: "Full declaration",
          open: false,
          rowsHtml: row({ title: "Poggle", metaHtml: ["<code>" + esc(review.document) + "</code>"] }),
        }),
      footHtml: confirm
        ? callout("Approval expires in ten minutes. Admetos checks the manifest again before saving.") + confirm
        : "",
    }) +
    steps(!!state.client);
  return render(
    ctx.owner,
    changed.length
      ? "Registration applies across Admetos. Each workspace approves access separately."
      : "This service registration matches the manifest. Check installation and project access in Poggle.",
    pages,
  );
}

// A guided form can neither move an application to a new origin nor rotate
// any secret. Pass only the fresh, checked manifest to the normal registrar.
export async function confirmPoggle(ctx: Context, f: Field): Promise<Response | AppManifest> {
  const until = Number(f.until);
  if (
    formIssue(f, ["guided", "pin", "until", "approval", "confirmed"]) ||
    f.confirmed !== "yes" ||
    !f.approval ||
    f.approval.length > 256 ||
    !f.pin ||
    !pin.test(f.pin) ||
    !Number.isSafeInteger(until) ||
    until <= Date.now() ||
    until > Date.now() + lifetime
  )
    return failure(ctx.owner, "Start a fresh review and confirm it within ten minutes.", 400);
  const review = await proposed(ctx, f.pin);
  if (review instanceof Response) return review;
  if (
    until <= Date.now() ||
    !constantTimeEqual(f.approval, await seal(ctx, review, until)) ||
    !compare(review.state, review.manifest).changed.length
  ) {
    return failure(ctx.owner, "The registration or approval changed. Review it again.");
  }
  return review.manifest;
}

export function poggleRegistered(owner: boolean, app: RegisteredApp) {
  const secret = app.clientSecret;
  const credentials = facts([
    { label: "POGGLE_CLIENT_ID", valueHtml: '<code id="client-id">' + esc(app.clientId) + "</code>" },
    ...(secret
      ? [{ label: "POGGLE_CLIENT_SECRET", valueHtml: '<code id="client-secret">' + esc(secret) + "</code>" }]
      : []),
  ]);
  const guidance = secret
    ? "Store the secret in the private Worker now. This is the only time it appears."
    : "The existing secret is unchanged.";
  return render(
    owner,
    app.created
      ? "Poggle registered. Each workspace still needs an installation."
      : "Poggle updated. Review changes to installed tools with each workspace administrator.",
    panel({
      id: "registered-service",
      label: "Service credentials",
      bodyHtml: callout(guidance, secret ? "warn" : "neutral") + credentials,
    }) + steps(true),
  );
}
