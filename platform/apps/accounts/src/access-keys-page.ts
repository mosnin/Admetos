import { MCP_ACCESS_KEY_MAX_DAYS, MCP_ACCESS_KEY_SCOPES, SCOPES, mcpAddress } from "@admetos/contracts";
import { ACCESS_KEY_NAME_MAX, keyState, type AccessKey } from "./access-keys.js";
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

function keyRow(k: AccessKey, workspaces: Map<string, KeyWorkspace>, now: number): string {
  const state = keyState(k, now);
  const live = state === "live";
  const action = live
    ? `<form method="post" action="/mcp-keys/revoke">${hidden("key", k.id)}${button("Revoke", `data-destructive aria-label="Revoke ${esc(k.name)}"`)}</form>`
    : `<form method="post" action="/mcp-keys/delete">${hidden("key", k.id)}${button("Delete", `aria-label="Delete ${esc(k.name)}"`)}</form>`;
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
  const live = opts.keys.filter((k) => keyState(k, now) === "live").length;

  const minted = opts.minted
    ? panel({
        id: "new-key",
        label: opts.minted.name,
        bodyHtml: `${callout("Copy this key now. It is not shown again.", "warn")}
<div class="ui-pad">${input({ id: "minted-key", label: "Key", attrs: `value="${esc(opts.minted.key)}" readonly spellcheck="false" autocomplete="off"` })}
${input({ id: "minted-url", label: "Server URL", attrs: `value="${esc(mcpAddress(opts.minted.slug))}" readonly spellcheck="false"` })}</div>`,
      })
    : "";

  const list = panel({
    id: "keys",
    label: "Keys",
    ...(opts.keys.length ? { note: String(opts.keys.length) } : {}),
    bodyHtml: opts.keys.length ? rows(opts.keys.map((k) => keyRow(k, byId, now)).join(""), "Access keys") : emptyState("No keys yet."),
  });

  const workspaceOptions = opts.workspaces.map((w, i) => `<option value="${esc(w.slug)}"${i === 0 ? " selected" : ""}>${esc(workspaceLabel(w))}</option>`).join("");
  const expiryOptions = EXPIRY_DAYS.map((d) => `<option value="${d}"${d === DEFAULT_DAYS ? " selected" : ""}>${d} days</option>`).join("");
  const scopes = MCP_ACCESS_KEY_SCOPES.map((s) => {
    const id = `scope-${s.replace(/[^a-z]/g, "-")}`;
    const checked = s.endsWith(":read") ? " checked" : "";
    return `<li><label class="ui-choice ui-consent rounded-control" data-control for="${id}"><input type="checkbox" id="${id}" name="scope" value="${esc(s)}"${checked}><span class="ui-row-main"><span class="ui-row-title">${esc(SCOPES[s])}</span><span class="ui-row-meta"><code>${esc(s)}</code></span></span></label></li>`;
  }).join("");
  const form = panel({
    id: "create",
    label: "New key",
    bodyHtml: `<form method="post" action="/mcp-keys" aria-label="New access key">
<div class="ui-pad ui-form-row">${input({ id: "key-name", label: "Name", attrs: `name="name" maxlength="${ACCESS_KEY_NAME_MAX}" required autocomplete="off" placeholder="Grok"` })}
${select({ id: "key-org", label: "Workspace", attrs: `name="org" required`, optionsHtml: workspaceOptions })}
${select({ id: "key-days", label: "Expires after", attrs: `name="days"`, optionsHtml: expiryOptions })}</div>
<fieldset class="ui-sec"><legend class="ui-sec-h">Permissions</legend><ul class="ui-choices" data-cols role="list">${scopes}</ul></fieldset>
<div class="ui-foot">${button("Create key", "data-primary")}</div>
</form>`,
  });

  return page(
    "Access keys",
    view({
      title: "Access keys",
      answer: live ? `${live} live` : "For AI clients that take a pasted key",
      back: { href: "/", label: "Your account" },
      stack: true,
      bodyHtml: `${opts.error ? callout(esc(opts.error), "bad") : ""}${minted}${list}${form}`,
    }),
    status,
    { layout: "console" },
  );
}
