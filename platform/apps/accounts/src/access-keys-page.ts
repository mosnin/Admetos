import { agentInstalls } from "../../../packages/site-kit/src/agents.js";
import { MCP_ACCESS_KEY_MAX_DAYS, MCP_ACCESS_KEY_SCOPES, SCOPES, mcpAddress } from "@admetos/contracts";
import { ACCESS_KEY_NAME_MAX, ACCESS_KEY_PRESETS, ACCESS_KEY_SPEND_SCOPES, keyState, type AccessKey } from "./access-keys.js";
import { esc, hidden, page } from "./pages.js";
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

const EXPIRY_DAYS = [7, 30, 60, MCP_ACCESS_KEY_MAX_DAYS] as const;
const DEFAULT_DAYS = 30;

function workspaceLabel(w: KeyWorkspace | undefined): string {
  if (!w) return "A workspace you left";
  return w.personal ? "Personal" : w.name;
}

function keyRow(k: AccessKey, workspaces: Map<string, KeyWorkspace>, now: number, selected?:string): string {
  const state = keyState(k, now);
  const live = state === "live";
  const action = live
    ? `<form method="post" action="/mcp-keys/revoke">${hidden("key", k.id)}${hidden("workspace", selected)}${button("Revoke", `data-destructive aria-label="Revoke ${esc(k.name)}"`)}</form>`
    : `<form method="post" action="/mcp-keys/delete">${hidden("key", k.id)}${hidden("workspace", selected)}${button("Delete", `aria-label="Delete ${esc(k.name)}"`)}</form>`;
  return row({
    title: k.name,
    metaHtml: [
      esc(workspaceLabel(workspaces.get(k.organizationId))),
      `<code>…${esc(k.hint)}</code>`,
      `${k.scopes.length} ${k.scopes.length === 1 ? "permission" : "permissions"}`,
      live ? `Expires ${at(k.expiresAt)}` : "",
      k.lastUsedAt ? `Used ${at(k.lastUsedAt)}` : "Never used",
    ],
    valueHtml: stateWord(live ? "Live" : state === "expired" ? "Expired" : "Revoked", live ? "good" : "neutral"),
    actionsHtml: action,
  });
}

export function accessKeysPage(
  opts: {
    keys: AccessKey[];
    mcpOrigin?:string;
    selected?: string | undefined;
    workspaces: KeyWorkspace[];
    /** The key just minted, shown this once, and where it reaches. */
    minted?: { key: string; name: string; slug: string };
    error?: string;
    now?: number;
  },
  status = 200,
): Response {
  const now = opts.now ?? Date.now();
  const byId = new Map(opts.workspaces.map((w) => [w.id, w]));
  const selected = opts.workspaces.find(w=>w.slug===opts.selected);
  const keys = selected ? opts.keys.filter(k=>k.organizationId===selected.id) : opts.keys;
  const live = keys.filter((k) => keyState(k, now) === "live").length;

  const minted = opts.minted
    ? panel({
        id: "new-key",
        label: opts.minted.name,
        bodyHtml: `${callout("Copy this key now. It is not shown again.", "warn")}
<div class="ui-pad">${copyField("minted-key", "Key", opts.minted.key)}
${copyField("minted-url", "Server URL", mcpAddress(opts.minted.slug,opts.mcpOrigin))}</div>`,
      })
    : "";

  const list = panel({
    id: "keys",
    label: "Keys",
    ...(keys.length ? { note: String(keys.length) } : {}),
    bodyHtml: keys.length ? rows(keys.map((k) => keyRow(k, byId, now, opts.selected)).join(""), "Access keys") : emptyState("No keys yet."),
    ...(selected ? {footHtml:'<a href="/mcp-keys#keys">Keys in all workspaces</a>'} : {}),
  });

  const workspaceOptions = opts.workspaces.map((w, i) => `<option value="${esc(w.slug)}"${(opts.selected ? w.slug === opts.selected : i === 0) ? " selected" : ""}>${esc(workspaceLabel(w))}</option>`).join("");
  const picker = opts.workspaces.length>1 ? `<form class="space-picker" method="get" action="/mcp-keys">
    <label for="client-space">Workspace</label>
    <select id="client-space" name="org">${workspaceOptions}</select>
    <button class="ui-btn" type="submit">Switch</button></form>` : "";
  const active = selected ?? (opts.workspaces.length===1 ? opts.workspaces[0] : undefined);
  const connection = active ? connectPanel(active,opts.mcpOrigin) : "";
  const expiryOptions = EXPIRY_DAYS.map((d) => `<option value="${d}"${d === DEFAULT_DAYS ? " selected" : ""}>${d} days</option>`).join("");
  const preset = (value: string, title: string, meta: string, checked = false) =>
    `<li><label class="ui-choice ui-consent" data-control for="preset-${value}"><input type="radio" id="preset-${value}" name="preset" value="${value}"${checked ? " checked" : ""}><span class="ui-row-main"><span class="ui-row-title">${esc(title)}</span><span class="ui-row-meta">${esc(meta)}</span></span></label></li>`;
  const presets = [
    preset("read", "Read", `${ACCESS_KEY_PRESETS.read.length} permissions. Nothing that writes or spends.`, true),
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
${selected ? hidden("org",selected.slug) + `<span class="ui-field"><span class="ui-label">Workspace</span><strong>${esc(workspaceLabel(selected))}</strong></span>` :
    select({ id: "key-org", label: "Workspace", attrs: `name="org" required`, optionsHtml: workspaceOptions })}
${select({ id: "key-days", label: "Expires after", attrs: `name="days"`, optionsHtml: expiryOptions })}</div>
<fieldset class="ui-sec"><legend class="ui-sec-h">Permissions</legend><ul class="ui-choices" data-cols data-presets role="list">${presets}</ul></fieldset>
<fieldset class="ui-sec ui-custom" id="custom-scopes" aria-label="Each permission"><ul class="ui-choices" data-cols role="list">${scopes}</ul></fieldset>
<div class="ui-foot">${button("Create key", "data-primary")}</div>
</form>`,
  });

  return page(
    "Access keys",
    view({
      title: "Access keys",
      answer: (selected ? selected.name : "All workspaces") + " · " + (live ? `${live} live` : "Connect an AI client"),
      back: opts.selected ? { href: "/dashboard/agents?org=" + encodeURIComponent(opts.selected), label: "Agents" } : { href: "/account", label: "Your account" },
      stack: true,
      actionHtml: opts.workspaces.length ? '<a class="ui-btn" data-primary href="#create">New key</a>' : "",
      bodyHtml: `${opts.error ? callout(esc(opts.error), "bad") : ""}${minted}${picker}${opts.minted ? "" : connection}${list}${opts.workspaces.length ? form : ""}`,
    }),
    status,
    { layout: "console", current:"key", ...(opts.selected ? {workspace:opts.selected} : {}), head: `<script src="/assets/access-keys.js" defer></script>` },
  );
}

function connectPanel(workspace:KeyWorkspace,origin?:string) {
  const url = mcpAddress(workspace.slug,origin);
  const safe = /^https:\/\/[a-z0-9.-]+(:[0-9]+)?\/[a-z0-9-]+$/i.test(url);
  const clients = safe ? agentInstalls({
    id:"admetos-"+workspace.slug, name:"Admetos", domain:null, theme:null,
    tagline:null, category:"Platform", mcp:url,
  }) : null;
  const lines = clients?.map(client=>{
    const value = client.language==="json" ? JSON.stringify(JSON.parse(client.command)) : client.command;
    const label = client.language==="json" ? "Server-side tools" : "Terminal command";
    return `<details class="client-command"><summary>${esc(client.name)}</summary>
      ${copyField("client-"+client.id,label,value)}
      <p>${client.language==="json" ? "Use the tools configuration on your server. Keep any key in a secret store." :
        "Run this command with the client installed. Complete sign-in and review the requested permissions."}</p>
    </details>`;
  }).join("") ?? "";
  return panel({id:"connect",label:"Connect an AI client",bodyHtml:
    `<div class="ui-pad">${copyField("server-address","Workspace MCP server",url)}
    <p>Use sign-in when your client supports it. Only create a key if the client requires one.</p>
    ${lines}</div>`});
}

/** A read-only value with a Copy button; the button appears only once the script can copy. */
function copyField(id: string, label: string, value: string): string {
  const field = id === "minted-key"
    ? input({ id, label, attrs: `value="${esc(value)}" readonly spellcheck="false" autocomplete="off"` })
    : `<span class="ui-field"><label class="ui-label" for="${id}">${esc(label)}</label><textarea readonly id="${id}" rows="${Math.max(2,Math.ceil(value.length/32))}" spellcheck="false" autocomplete="off">${esc(value)}</textarea></span>`;
  return `<div class="ui-copy">${field}<button type="button" class="ui-btn" data-copy="${id}" aria-label="Copy ${esc(label.toLowerCase())}" hidden>Copy</button><span class="ac-sr" role="status" data-copied="${id}"></span></div>`;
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
          b.textContent = "Select and copy";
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
