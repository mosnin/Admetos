import { hasCredentialPrefix } from "../../../packages/contracts/src/credential-prefixes.ts";
import { ticketStatus } from "../src/view-tickets.ts";

// The sandbox projects a single search page. It has no MCP tools, local
// storage or network access. Product strings only enter text nodes.
(() => {
  "use strict";
  const get = id => document.getElementById(id);
  const heading = get("heading"), list = get("list"), controls = get("controls");
  const filter = get("filter"), effect = get("effect"), reset = get("reset");
  const pager = get("pager"), range = get("range"), prev = get("prev"), next = get("next");
  const count = get("count"), note = get("note"), notice = get("notice"), message = get("message");
  const record = a => !!a && typeof a === "object" && !Array.isArray(a);
  const node = (tag, label, kind) => {
    const el = document.createElement(tag);
    if (kind) el.className = kind;
    if (label) el.textContent = label;
    return el;
  };
  function status(el, text) {
    el.textContent = text;
    el.hidden = !text;
  }
  const clean = (s, n = 160) => typeof s === "string" ? s.slice(0, n)
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").trim() : "";
  const slug = s => typeof s === "string" && s.length <= 40 && /^[a-z][a-z0-9-]*[a-z0-9]$/.test(s);
  const fields = values => Array.isArray(values)
    ? values.slice(0, 30).map(s => clean(s, 80)).filter(Boolean).join(", ") : "";
  const effects = new Map([["read", "Read"], ["write", "Write"], ["external", "External"], ["destructive", "Destructive"]]);
  function requirements(entry) {
    const { requiresChangeReview: preview, requiresApproval: votes, restrictedInputs: rules } = entry;
    if (preview === undefined && votes === undefined && rules === undefined) return {};
    if (preview !== true || entry.effect === "read" || entry.nativeName !== undefined || entry.details?.returnsCredential) return;
    const tags = ["Needs preview"];
    let quorum;
    if (votes !== undefined) {
      if (!record(votes) || Object.keys(votes).length !== 2) return;
      const { people: n, admins: a } = votes;
      if (!Number.isInteger(n) || !Number.isInteger(a) || n < 1 || n > 5 || a < 0 || a > n) return;
      tags.push(n + (n === 1 ? " approval" : " approvals"));
      quorum = "At least " + n + (n === 1 ? " person" : " people") +
        (a ? ", including " + a + (a === 1 ? " admin" : " admins") : "") + ". Policy can require more.";
    }
    const types = new Map([["amount", "amount"], ["count", "count"], ["domain", "exact domain"], ["enum", "exact choice"]]);
    const names = new Set(), inputs = [];
    if (rules !== undefined) {
      if (!Array.isArray(rules) || !rules.length || rules.length > 8) return;
      for (const r of rules) {
        if (!record(r) || Object.keys(r).length !== 2 || !types.has(r.type)) return;
        const s = r.argument;
        if (typeof s !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(s) ||
            ["idempotencyKey", "prototype", "constructor"].includes(s) || names.has(s)) return;
        names.add(s);
        inputs.push(s + " · " + types.get(r.type));
      }
      tags.push("Limited inputs");
    }
    return { tags: tags.join(" · "), quorum, inputs: inputs.join("\n"), names };
  }
  function row(entry, apps, check) {
    if (!record(entry)) return;
    const id = apps ? entry.id : entry.app;
    if (!slug(id) || hasCredentialPrefix(id)) return;
    const li = node("li");
    const label = node("div", null, apps ? "app" : "name");
    if (apps) {
      const name = clean(entry.name, 100) || id;
      label.append(node("strong", name), node("code", id));
      li.append(label);
      return { li, search: (name + " " + id).toLowerCase() };
    }
    const { name, effect } = entry;
    if (typeof name !== "string" || name.length > 256 || !name.startsWith(id + "_") ||
        hasCredentialPrefix(name) || hasCredentialPrefix(name.slice(id.length + 1)) ||
        !/^[A-Za-z0-9_.-]+$/.test(name) || !effects.has(effect)) return;
    const short = name.slice(id.length + 1).replace(/[._-]+/g, " ").trim();
    const title = clean(entry.title, 100) || short.charAt(0).toUpperCase() + short.slice(1) || name;
    const description = clean(entry.description, 280);
    const req = requirements(entry);
    if (!req) return;
    const panel = node("details");
    panel.name = "directory";
    const summary = node("summary");
    const badge = node("span", check ? check.label : effects.get(effect), "effect");
    badge.dataset.effect = check && !check.ready ? "unknown" : effect;
    label.append(node("strong", title), node("code", name));
    if (req.tags) label.append(node("span", req.tags, "limits"));
    summary.append(label, badge);
    const dl = node("dl");
    function item(k, v) {
      if (!v) return;
      const pair = node("div");
      pair.append(node("dt", k), node("dd", v));
      dl.append(pair);
    }
    item("App", id);
    if (req.tags) item("Change", "Requires a matching preview. Direct changes and automatic undo are unavailable.");
    item("Approval", req.quorum);
    item("Required here", req.inputs);
    item(check ? "Status" : "Description", description);
    const args = Array.isArray(entry.arguments) ? entry.arguments.slice(0, 30).map(a =>
      typeof a === "string" && a.endsWith("?") && req.names?.has(a.slice(0, -1)) ? a.slice(0, -1) : a) : [];
    item("Inputs", fields(args));
    if (record(entry.details)) {
      const info = entry.details;
      item("Scopes", fields(info.requiredScopes));
      if (info.returnsCredential === true) item("Output", "Returns a credential. Keep it private.");
      if (info.requiresIdempotencyKey === true) item("Action key", "Required to avoid repeating this change.");
    }
    item("Native name", clean(entry.nativeName));
    panel.append(summary, dl);
    li.append(panel);
    return { li, effect, review: req.tags, votes: req.quorum, limited: req.inputs,
      search: [name, title, description, req.inputs, clean(entry.nativeName)].join(" ").toLowerCase() };
  }

  // Render fixed copy only, separate from the schema badges on each row.
  function showTicket(code) {
    const [title, text, normal] = {
      covered: [rows.length === 1 ? "Ticket available at check time" : "Tickets covered all " + rows.length + " reads", "Availability can change. No tickets were reserved.", true],
      together: ["Tickets covered the group", "Keep these reads together. No tickets were reserved.", true],
      unmetered: ["No ticket limit", "This connection still checks access on every read.", true],
      missing: ["Check incomplete", "Some read schemas could not be confirmed. Stop before reading."],
      short: ["Not enough tickets", "The shared limit could not cover every read. Stop here."],
      spent: ["A ticket was already used", "Check the earlier request before trying again."],
      partialGroup: ["Group incomplete", "Check every required read together."],
      noRoute: ["Group unavailable", "This connection cannot run the required group. Keep it together."],
      needsLimit: ["Ticket limit required", "Check the connection before planning these reads."],
      cannotCover: ["Plan unavailable", "The ticket check did not cover every read. Stop here."],
    }[code];
    notice.className = normal ? "ticket" : "ticket stopped";
    notice.replaceChildren(node("strong", title), node("span", text));
    notice.hidden = false;
  }

  // Project a bounded set of schema checks. Do not display input values,
  // product prose or arbitrary status messages in an availability report.
  function readRows(data) {
    const ticket = data.readCheck === 3 || data.readCheck === 4;
    const conditional = ticket || data.readCheck === 2;
    if ((!conditional && data.readCheck !== 1) || !Array.isArray(data.reads) ||
        data.reads.length < 1 || data.reads.length > (data.readCheck === 4 ? 12 : 6) ||
        (!ticket && Object.keys(data).length !== 3)) return;
    const found = [], seen = new Set(), guards = new Set(), listed = [];
    let complete = true;
    for (const value of data.reads) {
      if (!record(value) || typeof value.name !== "string" || value.name.length > 192 || seen.has(value.name) ||
          value.requiresChangeReview !== undefined || value.requiresApproval !== undefined || value.restrictedInputs !== undefined) return;
      const { state, name, details } = value;
      if (Object.keys(value).length !== (state === "listed" ? (conditional ? 5 : 4) : state === "unavailable" ? 2 : 3)) return;
      if (conditional && state === "listed") {
        const key = value.ifReadMatches;
        if (typeof key !== "string" || key.length !== 71 || !/^sha256:[0-9a-f]{64}$/.test(key) || guards.has(key)) return;
        guards.add(key);
      } else if (value.ifReadMatches !== undefined) return;
      const sep = name.indexOf("_");
      if (sep < 2 || name.length === sep + 1 || name.length > sep + 129 || name.startsWith("admetos_")) return;
      seen.add(name);
      const entry = { name, app: name.slice(0, sep), effect: "read" };
      let label;
      if (state === "listed") {
        if (value.effect !== "read" || !record(details) || details.returnsCredential !== false ||
            details.requiresIdempotencyKey !== undefined || !Array.isArray(details.areas) || details.areas.includes("secrets") ||
            !record(details.inputSchema) || details.inputSchema.type !== "object" || !fields(details.requiredScopes) ||
            !fields(details.principals)) return;
        listed.push(name);
        label = "Listed";
        entry.description = ticket ? "Schema found. Recheck access and inputs before reading." : conditional
          ? "A fresh comparison is available for this read. Check permission before use."
          : "Read schema returned. Check permissions again before use.";
        if (!ticket) entry.details = { requiredScopes: details.requiredScopes };
        const { properties, required } = details.inputSchema;
        if (!ticket && record(properties)) {
          if (required !== undefined && (!Array.isArray(required) || required.length > 2048)) return;
          const needs = new Set(required);
          entry.arguments = Object.keys(properties).slice(0, 30).map(k => needs.has(k) ? k : k + "?");
        }
      } else if (state === "schema_omitted" && value.effect === "read" && details === undefined) {
        label = "Describe";
        entry.description = "The schema was too large. Request the individual description.";
      } else if (state === "unavailable" && value.effect === undefined && details === undefined) {
        label = "Unavailable";
        entry.description = "The connection could not confirm this read.";
      } else return;
      const item = row(entry, false, { label, ready: state === "listed" });
      if (!item) return;
      found.push(item);
      if (state !== "listed") complete = false;
    }
    if (data.complete !== complete) return;
    const code = ticket ? ticketStatus(data, listed, found.length) : undefined;
    if (!ticket || code) return { found, code };
  }

  let rows = [], apps = false, offset = 0;
  const groupSize = () => apps ? 6 : 4;
  // Move only within the single response held in memory. No cursor is
  // sent to the host. A filter change always returns to the first group.
  function apply(start = 0) {
    const step = groupSize();
    offset = start;
    const query = filter.value.trim().toLowerCase();
    const mode = apps ? "" : effect.value;
    let shown = 0;
    for (const item of rows) {
      const match = (!query || item.search.includes(query)) &&
        (!mode || mode === item.effect || (["review", "votes", "limited"].includes(mode) && item[mode]));
      item.li.hidden = !match || shown < offset || shown >= offset + step;
      if (item.li.hidden) item.li.querySelector("details")?.removeAttribute("open");
      if (match) shown++;
    }
    list.hidden = !shown;
    pager.hidden = shown <= step;
    prev.disabled = offset === 0;
    next.disabled = offset + step >= shown;
    range.textContent = pager.hidden ? "" : (offset + 1) + "–" + Math.min(offset + step, shown) + " of " + shown;
    reset.hidden = !query && !mode;
    const total = rows.length;
    count.textContent = (shown === total ? total : shown + " of " + total) + " on this page";
    status(message, shown ? "" : total ? "No matches on this page. Try a different filter." :
      apps ? "No apps were returned on this page." : "No tools were returned on this page.");
  }
  filter.addEventListener("input", () => apply());
  effect.addEventListener("change", () => apply());
  prev.addEventListener("click", () => { apply(offset - groupSize()); list.focus(); });
  next.addEventListener("click", () => { apply(offset + groupSize()); list.focus(); });
  reset.addEventListener("click", () => {
    filter.value = effect.value = "";
    apply();
    filter.focus();
  });

  function clear(reason) {
    rows = [];
    list.replaceChildren();
    filter.value = effect.value = "";
    controls.hidden = list.hidden = reset.hidden = pager.hidden = true;
    range.textContent = "";
    count.textContent = "";
    heading.textContent = "Admetos directory";
    status(note, "");
    notice.className = "";
    status(notice, "");
    status(message, reason);
  }
  function present(result) {
    clear("No directory results to show. Check the conversation for details.");
    if (!record(result) || result.isError || !record(result.structuredContent)) return;
    const data = result.structuredContent;
    const checking = data.readCheck !== undefined || data.reads !== undefined;
    apps = Array.isArray(data.apps);
    const page = checking ? readRows(data) : { found: [] };
    if (!page) return;
    const { found, code } = page;
    if (!checking) {
      if (apps === Array.isArray(data.tools)) return;
      const entries = apps ? data.apps : data.tools;
      if (entries.length > (apps ? 24 : 25)) return;
      for (const entry of entries) {
        const item = row(entry, apps);
        if (!item) return;
        found.push(item);
      }
    }
    rows = found;
    heading.textContent = code ? "Ticket check" : checking ? "Read checks" : apps ? "Available apps" : "Matching tools";
    list.className = apps ? "apps" : "tools";
    list.replaceChildren(...rows.map(r => r.li));
    effect.hidden = apps || checking;
    controls.hidden = rows.length < 2;
    if (checking) {
      if (code) {
        showTicket(code);
        status(note, "No records opened or tickets spent. Each read needs a fresh permission check.");
      } else {
        if (!data.complete) status(notice, "Some read schemas could not be confirmed.");
        status(note, "No records opened. Open a row for details. Inputs marked “?” are optional.");
      }
      apply();
      return;
    }
    const ranked = !apps && data.ranking === "across_windows";
    if (Array.isArray(data.unavailable) && data.unavailable.length) {
      status(notice, "Some apps were unavailable. These results are incomplete.");
    } else if (ranked && (!record(data.coverage) || data.coverage.complete !== true || data.nextCursor)) {
      status(notice, "These matches cover part of the directory. Check the other groups before choosing the best match.");
    }
    const hint = ranked && data.nextCursor ? "Ask to continue the ranked search, even if this group has no hits."
      : ranked ? "Top matches only. Use ordinary search to list every match."
      : data.nextCursor ? "Ask for more results to continue beyond this set."
      : apps ? "Ask for tools by app ID. Access is checked again on use."
      : "Open a tool for details. Inputs marked “?” are optional. Access is checked again on use.";
    status(note, rows.length || data.nextCursor ? hint : "");
    apply();
  }
  // The only peer is this iframe's immediate host or sandbox proxy. The
  // initial destination may have an opaque origin. No account or user data
  // travels back. Pin the peer's origin on the first valid handshake.
  if (window.parent === window) return;
  const peer = window.parent;
  const version = "2026-01-26";
  let origin, closed = false, size = "";
  const send = payload => peer.postMessage({ jsonrpc: "2.0", ...payload },
    origin && origin !== "null" ? origin : "*");
  const notify = (method, params) => send({ method, params });
  function theme(context) {
    if (context?.theme === "dark" || context?.theme === "light") {
      document.documentElement.dataset.theme = context.theme;
    }
  }
  const resize = new ResizeObserver(() => {
    if (closed || origin === undefined) return;
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    const width = document.documentElement.clientWidth;
    const next = width + "/" + height;
    if (next !== size && width > 0 && height > 0) {
      size = next;
      notify("ui/notifications/size-changed", { width, height });
    }
  });
  function close(reason) {
    closed = true;
    window.clearTimeout(timeout);
    window.removeEventListener("message", receive);
    resize.disconnect();
    clear(reason);
  }
  function receive(event) {
    const msg = event.data;
    if (closed || event.source !== peer || !record(msg) || msg.jsonrpc !== "2.0" ||
        origin !== undefined && event.origin !== origin) return;
    if (origin === undefined) {
      if (msg.id !== 1 || msg.method !== undefined) return;
      if (msg.error !== undefined || msg.result?.protocolVersion !== version) {
        close("This host can show the text results in the conversation.");
        return;
      }
      window.clearTimeout(timeout);
      origin = event.origin;
      theme(msg.result.hostContext);
      notify("ui/notifications/initialized", {});
      resize.observe(document.body);
      return;
    }
    if (typeof msg.method !== "string") return;
    if (msg.id !== undefined) {
      const id = msg.id;
      if (!Number.isSafeInteger(id) && !(typeof id === "string" && id.length <= 128)) return;
      if (msg.method === "ui/resource-teardown") {
        close("The directory is closed.");
        send({ id, result: {} });
      } else if (msg.method === "ping") send({ id, result: {} });
      else send({ id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    switch (msg.method) {
      case "ui/notifications/host-context-changed":
        theme(msg.params);
        break;
      case "ui/notifications/tool-input":
        clear("Waiting for search results.");
        break;
      case "ui/notifications/tool-result":
        present(msg.params);
        break;
      case "ui/notifications/tool-cancelled":
        clear("Search cancelled.");
        break;
    }
  }
  const timeout = window.setTimeout(() => close("Use the text results in the conversation."), 15_000);
  window.addEventListener("message", receive);
  send({ id: 1, method: "ui/initialize", params: {
    appInfo: { name: "Admetos directory", version: "1.1.0" },
    appCapabilities: { availableDisplayModes: ["inline"] }, protocolVersion: version,
  } });
})();
