import { MCP_ACCESS_KEY_MAX_DAYS, MCP_ACCESS_KEY_SCOPES, SCOPES, mcpAddress } from "@admetos/contracts";
import { ACCESS_KEY_NAME_MAX, ACCESS_KEY_PRESETS, ACCESS_KEY_SPEND_SCOPES, keyState, type AccessKey } from "./access-keys.js";
import { esc, hidden, page } from "./pages.js";
import { togetherNotice } from "./mcp-read-fields.js";
import { at, button, callout, emptyState, input, panel, row, rows, select, stateWord, view } from "./ui.js";

/**
 * The person's MCP access keys (ADR 0059): the key just minted, shown once;
 * every key, live or not, with revoke and delete; and the form for a new one.
 */

export interface KeyWorkspace {
  id: string;
  slug: string;
  name: string;
  personal: boolean;
}

const EXPIRY_DAYS = [1, 7, 30, 60, MCP_ACCESS_KEY_MAX_DAYS] as const;
const DEFAULT_DAYS = 30;

function workspaceLabel(w: KeyWorkspace | undefined): string {
  if (!w) return "A workspace you left";
  return w.personal ? "Personal" : w.name;
}

function permissionLink(slug: string, id: string, text: string, label: string) {
  const query = new URLSearchParams({ org: slug, target: "key:" + id });
  return `<a class="ui-btn orbit-button" href="/mcp-permissions?${esc(query.toString())}" aria-label="${esc(text + " for " + label)}">${esc(text)}</a>`;
}

function keyRow(k: AccessKey, workspaces: Map<string, KeyWorkspace>, now: number): string {
  const state = keyState(k, now);
  const live = state === "live";
  const workspace = workspaces.get(k.organizationId);
  const action = live
    ? `<form method="post" action="/mcp-keys/revoke">${hidden("key", k.id)}${button("Revoke", `data-destructive aria-label="Revoke ${esc(k.name)}"`)}</form>`
    : `<form method="post" action="/mcp-keys/delete">${hidden("key", k.id)}${button("Delete", `aria-label="Delete ${esc(k.name)}"`)}</form>`;
  return row({
    title: k.name,
    metaHtml: [
      esc(workspaceLabel(workspaces.get(k.organizationId))),
      `<code>…${esc(k.hint)}</code>`,
      `${k.scopes.length} ${k.scopes.length === 1 ? "permission" : "permissions"}`,
      k.fixedRead ? "Fixed reads" : k.requiresSelection ? "Individual selection required" : "Inheritance allowed by key",
      k.grantUsage?.oncePerTool ? "One ticket per tool" : "",
      k.grantUsage ? `${k.grantUsage.used} of ${k.grantUsage.limit} lifetime read grants used` : "",
      live ? `Expires ${at(k.expiresAt)}` : "",
      k.lastUsedAt ? `Used ${at(k.lastUsedAt)}` : "Never used",
    ],
    valueHtml: stateWord(live ? "Live" : state === "expired" ? "Expired" : state === "exhausted" ? "Exhausted" : "Revoked", live ? "good" : "neutral"),
    actionsHtml: ((live || state === "exhausted") && workspace ? permissionLink(workspace.slug, k.id, "Permissions", k.name) : "") + action,
  });
}

export function accessKeysPage(
  opts: {
    keys: AccessKey[];
    mcpOrigin?: string;
    workspaces: KeyWorkspace[];
    /** The key just minted, shown this once, and where it reaches. */
    minted?: { key: string; name: string; slug: string; id: string; requiresSelection: boolean; fixedRead?: boolean; readGrantLimit?: number; oncePerTool?: true; issueTogether?: true };
    error?: string;
    now?: number;
  },
  status = 200,
): Response {
  const now = opts.now ?? Date.now();
  const byId = new Map(opts.workspaces.map((w) => [w.id, w]));
  const live = opts.keys.filter((k) => keyState(k, now) === "live").length;

  const minted = opts.minted
    ? panel({
        id: "new-key",
        label: opts.minted.name,
        bodyHtml: `${callout("Copy this key now. It is not shown again.", "warn")}
<div class="ui-pad">${copyField("minted-key", "Key", opts.minted.key)}
${copyField("minted-url", "Server URL", mcpAddress(opts.minted.slug, opts.mcpOrigin))}</div>
${opts.minted.issueTogether ? callout(togetherNotice, "warn") : ""}
${opts.minted.oncePerTool ? callout("One ticket per selected tool with the exact arguments you reviewed. A lost response can spend the ticket.") : ""}
${opts.minted.readGrantLimit ? callout(`Lifetime read grant limit · ${opts.minted.readGrantLimit}. Keep this key private. A grant counts even if delivery fails.`) : ""}
${opts.minted.fixedRead ? callout("Only your reviewed reads are eligible. Graph access is off. Revoke and replace this key to change the list.")
  : opts.minted.requiresSelection ? callout("Product tools and workspace graph reads start off. Copy the key to secure storage first, then choose what it can use.") : ""}`,
        footHtml: permissionLink(opts.minted.slug, opts.minted.id, opts.minted.fixedRead ? "Review access" : "Choose access", opts.minted.name),
      })
    : "";

  const list = panel({
    id: "keys",
    label: "Keys",
    ...(opts.keys.length ? { note: String(opts.keys.length) } : {}),
    bodyHtml: opts.keys.length ? rows(opts.keys.map((k) => keyRow(k, byId, now)).join(""), "Access keys") : emptyState("No keys yet."),
  });

  const workspaceOptions = opts.workspaces.map((w, i) => `<option value="${esc(w.slug)}"${i === 0 ? " selected" : ""}>${esc(workspaceLabel(w))}</option>`).join("");
  const expiryOptions = EXPIRY_DAYS.map((d) => `<option value="${d}"${d === DEFAULT_DAYS ? " selected" : ""}>${d} ${d === 1 ? "day" : "days"}</option>`).join("");
  const preset = (value: string, title: string, meta: string, checked = false) =>
    `<li><label class="ui-choice ui-consent" data-control for="preset-${value}"><input type="radio" id="preset-${value}" name="preset" value="${value}"${checked ? " checked" : ""}><span class="ui-row-main"><span class="ui-row-title">${esc(title)}</span><span class="ui-row-meta">${esc(meta)}</span></span></label></li>`;
  const presets = [
    preset("read", "Read", `${ACCESS_KEY_PRESETS.read.length} permissions. Read scopes without paid permissions.`, true),
    preset("readwrite", "Read and write", "Also writes context and files, publishes events and sends texts."),
    preset("custom", "Custom", "Choose each permission."),
  ].join("");
  const scopes = MCP_ACCESS_KEY_SCOPES.map((s) => {
    const id = `scope-${s.replace(/[^a-z]/g, "-")}`;
    const spends = ACCESS_KEY_SPEND_SCOPES.includes(s);
    const checked = (ACCESS_KEY_PRESETS.read as readonly string[]).includes(s) ? " checked" : "";
    const word = spends ? ` ${stateWord("Spends money", "warn")}` : "";
    return `<li><label class="ui-choice ui-consent" data-control for="${id}"><input type="checkbox" id="${id}" name="scope" value="${esc(s)}"${checked}><span class="ui-row-main"><span class="ui-row-title">${esc(SCOPES[s])}${word}</span><span class="ui-row-meta"><code>${esc(s)}</code></span></span></label></li>`;
  }).join("");
  const form = panel({
    id: "create",
    label: "New key",
    bodyHtml: `<form method="post" action="/mcp-keys" aria-label="New access key">
<div class="ui-pad ui-form-row">${input({ id: "key-name", label: "Name", attrs: `name="name" maxlength="${ACCESS_KEY_NAME_MAX}" required autocomplete="off" placeholder="Grok"` })}
${select({ id: "key-org", label: "Workspace", attrs: `name="org" required`, optionsHtml: workspaceOptions })}
${select({ id: "key-days", label: "Expires after", attrs: `name="days"`, optionsHtml: expiryOptions })}</div>
<fieldset class="ui-sec"><legend class="ui-sec-h">How this key gets access</legend>
<ul class="ui-choices" data-cols role="list">
<li><label class="ui-choice ui-consent" data-control><input type="radio" name="selection" value="required" checked><span class="ui-row-main"><span class="ui-row-title">Choose tools after creation</span><span class="ui-row-meta">Start with product tools and graph reads off. This key will always need its own selection.</span></span></label></li>
<li><label class="ui-choice ui-consent" data-control><input type="radio" name="selection" value="inherit"><span class="ui-row-main"><span class="ui-row-title">Allow inheritance</span><span class="ui-row-meta">This key can use allowed tools immediately, including future tools within its scopes. Stricter settings still apply.</span></span></label></li>
</ul></fieldset>
<fieldset class="ui-sec"><legend class="ui-sec-h">Permissions</legend><ul class="ui-choices" data-cols data-presets role="list">${presets}</ul></fieldset>
<fieldset class="ui-sec ui-custom" id="custom-scopes" aria-label="Each permission"><ul class="ui-choices" data-cols role="list">${scopes}</ul></fieldset>
<div class="ui-foot">${button("Create key", "data-primary")}</div>
</form>`,
  });

  return page(
    "Access keys",
    view({
      title: "Access keys",
      actionHtml: '<a class="ui-btn orbit-button" href="/mcp-permissions">MCP permissions</a>',
      answer: live ? `${live} live` : "For AI clients that take a pasted key",
      back: { href: "/", label: "Your account" },
      stack: true,
      bodyHtml: `${opts.error ? callout(esc(opts.error), "bad") : ""}${minted}${list}
        ${panel({ id: "fixed", label: "Fixed read key", bodyHtml: `<div class="ui-pad">
          <p>Limit a key to an exact list of product reads for 15 minutes to 30 days. Graph access stays off. Changing the list requires a new key.</p>
          <p>If your workspace requires one ticket per tool, choose fixed reads and specify the exact arguments. Other keys cannot access products or the graph in that workspace.</p>
          <a class="ui-btn orbit-button" href="/mcp-keys/reads">Choose fixed reads</a></div>` })}
        ${form}`,
    }),
    status,
    { layout: "console", head: `<script src="/assets/access-keys.js" referrerpolicy="no-referrer" defer></script>` },
  );
}

/** A read-only value with a Copy button; the button appears only once the script can copy. */
function copyField(id: string, label: string, value: string): string {
  return `<div class="ui-copy">${input({ id, label, attrs: `value="${esc(value)}" readonly spellcheck="false" autocomplete="off"` })}<button type="button" class="ui-btn orbit-button" data-copy="${id}" aria-label="Copy ${esc(label.toLowerCase())}" hidden>Copy</button><span class="ac-sr" role="status" data-copied="${id}"></span></div>`;
}

/**
 * The page's one script (served at /assets/access-keys.js under
 * `script-src 'self'`): Copy buttons that say "Copied" for two seconds.
 * Without it the fields are still read-only and selectable.
 */
export const ACCESS_KEYS_SCRIPT = `(() => {
  for (const b of document.querySelectorAll("button[data-copy]")) {
    const field = document.getElementById(b.dataset.copy);
    if (!field) continue;
    b.hidden = false;
    let timer;
    b.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(field.value);
      } catch {
        field.select();
        if (!document.execCommand("copy")) {
          b.textContent = "Copy manually";
          return;
        }
      }
      b.textContent = "Copied";
      b.dataset.copied = "";
      const status = document.querySelector('[data-copied="' + b.dataset.copy + '"]');
      if (status) status.textContent = "Copied";
      clearTimeout(timer);
      timer = setTimeout(() => {
        b.textContent = "Copy";
        delete b.dataset.copied;
        if (status) status.textContent = "";
      }, 2000);
    });
  }
})();
`;
