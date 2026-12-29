// Both local transports use this request and metadata policy. Credentials
// stay with the injected transport. The gateway still checks each grant.
import { createHash } from "node:crypto";

const object = v => !!v && typeof v === "object" && !Array.isArray(v);
const only = (row, fields) => object(row) && Object.keys(row).every(key => fields.includes(key));
const one = rows => Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
const name = s => typeof s === "string" && !s.startsWith("admetos_") &&
  /^[a-z][a-z0-9-]{0,38}[a-z0-9]_[A-Za-z0-9_.-]{1,128}$/.test(s);

function member(row) {
  return object(row) && name(row.name) &&
    typeof row.ifReadMatches === "string" && /^sha256:[a-f0-9]{64}$/.test(row.ifReadMatches) &&
    (row.arguments === undefined || object(row.arguments));
}

const distinct = (rows, min, max) => Array.isArray(rows) && rows.length >= min && rows.length <= max &&
  rows.every(name) && new Set(rows).size === rows.length;

function permitted(method, params = {}, offered, { names, guide }) {
  switch (method) {
    case "initialize":
    case "server/discover":
    case "ping":
      return true;
    case "tools/list":
    case "skills/list":
    case "prompts/list":
    case "resources/list":
    case "resources/templates/list":
      return only(params, ["_meta"]);
    case "skills/get":
    case "resources/read":
      return params.uri === guide.uri && only(params, ["_meta", "uri"]);
    case "prompts/get":
      return params.name === "admetos-inventory" && only(params, ["_meta", "name", "arguments"]) &&
        (params.arguments === undefined || only(params.arguments, []));
    case "tools/call": {
      if (!only(params, ["_meta", "name", "arguments"]) || !names.includes(params.name)) return false;
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!object(args)) return false;
      switch (params.name) {
        case "admetos_search": {
          if (args.ticketReads !== undefined) return offered.wide && only(args, ["ticketReads"]) &&
            distinct(args.ticketReads, 7, 12);
          if (args.reads !== undefined) return only(args, ["reads", "includeReadGuards", "includeReadBudget"]) &&
            distinct(args.reads, 1, 6) &&
            (args.includeReadGuards === undefined || args.includeReadGuards === true) &&
            (args.includeReadBudget === undefined || args.includeReadBudget === true) &&
            !(args.includeReadGuards && args.includeReadBudget);
          return only(args, searchFields) && args.includeReadGuards === undefined &&
            args.includeReadBudget === undefined && (args.effect === undefined || args.effect === "read");
        }
        case "admetos_describe":
          return only(args, ["name"]) && (name(args.name) || names.includes(args.name));
        case "admetos_read":
          return only(args, [...singleFields, "untrustedInput"]) && member(args);
        case "admetos_read_group":
          return only(args, groupFields) &&
            (args.requireAllTickets === undefined || (offered.together && args.requireAllTickets === true)) &&
            Array.isArray(args.reads) && args.reads.length >= 2 && args.reads.length <= 3 &&
            args.reads.every(r => only(r, singleFields) && member(r)) &&
            new Set(args.reads.map(r => r.name)).size === args.reads.length;
      }
    }
  }
  return false;
}

const searchFields = ["query", "app", "effect", "limit", "cursor", "includeSchemas", "reads",
  "ticketReads", "includeReadBudget", "includeReadGuards", "rankWindows"];
const singleFields = ["name", "arguments", "ifReadMatches"];
const groupFields = ["reads", "untrustedInput", "requireAllTickets"];
const required = (schema, fields) => Array.isArray(schema.required) && schema.required.length === fields.length &&
  fields.every(field => schema.required.includes(field));
const exact = schema => schema?.type === "object" && schema.additionalProperties === false && object(schema.properties);
const flag = field => field?.type === "boolean" && one(field.enum) === true;
const guarded = schema => exact(schema) && required(schema, ["name", "ifReadMatches"]) &&
  schema.properties.name?.type === "string" && schema.properties.arguments?.type === "object" &&
  schema.properties.ifReadMatches?.type === "string" && schema.properties.ifReadMatches.pattern === "^sha256:[0-9a-f]{64}$";

function ticketMenu(tools, names) {
  if (!Array.isArray(tools) || tools.length !== names.length || tools.some(t =>
    !names.includes(t?.name) || t.annotations?.readOnlyHint !== true ||
    t.annotations.destructiveHint !== false || (names.indexOf(t.name) >= 2 && t.annotations.idempotentHint !== false) ||
    !exact(t.inputSchema))) return;
  const byName = new Map(tools.map(t => [t.name, t.inputSchema]));
  if (byName.size !== names.length) return;
  const [search, describe, read, group] = names.map(n => byName.get(n));
  const fields = search.properties, rows = group.properties.reads;
  const together = group.properties.requireAllTickets, wide = fields.ticketReads;
  if (only(fields, searchFields) && one(fields.effect?.enum) === "read" && flag(fields.includeReadBudget) &&
      fields.reads?.type === "array" && fields.reads.minItems === 1 && fields.reads.maxItems === 6 &&
      only(describe.properties, ["name"]) && required(describe, ["name"]) && describe.properties.name?.type === "string" &&
      guarded(read) && only(read.properties, [...singleFields, "untrustedInput"]) &&
      only(group.properties, groupFields) && required(group, ["reads"]) &&
      rows?.type === "array" && rows.minItems === 2 && rows.maxItems === 3 &&
      guarded(rows.items) && only(rows.items.properties, singleFields) &&
      (together === undefined || flag(together)) && (wide === undefined ||
        (flag(together) && wide?.type === "array" && wide.minItems === 7 && wide.maxItems === 12))) {
    return { together: !!together, wide: !!wide };
  }
}

function matches(item, guide) {
  const asset = one(item?.resources);
  return item?.uri === guide.uri && item.frontmatter?.name === guide.frontmatter.name &&
    item.frontmatter?.description === guide.frontmatter.description &&
    asset?.uri === guide.uri && asset.size === guide.resources[0].size && asset.digest === guide.resources[0].digest;
}

function compatible(method, result, { names, guide }) {
  switch (method) {
    case "initialize":
    case "server/discover":
      return typeof result.instructions === "string" && result.instructions.includes("Guarded personal ticket menu.");
    case "tools/list": return result.nextCursor === undefined && ticketMenu(result.tools, names);
    case "skills/list": return result.nextCursor === undefined && matches(one(result.skills), guide);
    case "skills/get": return matches(result.skill, guide);
    case "resources/list":
      return result.nextCursor === undefined && one(result.resources)?.uri === guide.uri;
    case "resources/templates/list":
      return result.nextCursor === undefined && Array.isArray(result.resourceTemplates) && !result.resourceTemplates.length;
    case "resources/read": {
      const file = one(result.contents);
      return file?.uri === guide.uri && file.mimeType === "text/markdown" && typeof file.text === "string" &&
        Buffer.byteLength(file.text) === guide.resources[0].size &&
        "sha256:" + createHash("sha256").update(file.text).digest("hex") === guide.resources[0].digest;
    }
    case "prompts/list": return result.nextCursor === undefined && one(result.prompts)?.name === "admetos-inventory";
    case "prompts/get": return one(result.messages)?.role === "user";
    case "ping": return true;
    default: return false;
  }
}

// Bound protocol discovery separately from ordinary tool replies. The
// latter have the shared transport's body, correlation and secrecy checks.
async function metadata(response, id, method, sensitive, profile) {
  const cap = 96 * 1024;
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > cap ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => {});
    throw Error();
  }
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.byteLength;
    if (size > cap) throw Error();
    chunks.push(bytes);
  }
  const reply = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  if (reply?.jsonrpc !== "2.0" || reply.id !== id || reply.error !== undefined ||
      !object(reply.result)) throw Error();
  const offered = compatible(method, reply.result, profile);
  if (!offered) throw Error();
  // This bridge offers only the pinned Markdown resource. Remove any
  // reference to the optional interactive viewer in a negotiated list.
  if (method === "tools/list") for (const tool of reply.result.tools) {
    delete tool._meta;
    if (profile.selection && tool.name === "admetos_search") {
      tool.description = "Use only exact names from the local read list, with reads and includeReadBudget or advertised ticketReads. Skip general discovery.";
    }
  }
  if (profile.selection && method === "prompts/list") reply.result.prompts = [];
  const body = JSON.stringify({ jsonrpc: "2.0", id, result: reply.result });
  if (sensitive.some(value => body.includes(value))) throw Error();
  return { offered, response: new Response(body, { headers: { "content-type": "application/json" } }) };
}

// The optional private file narrows the set again in the desktop host.
// A query could return metadata for another approved name. In this mode
// omit the inventory prompt and permit only exact discovery requests.
function selected(names, method, params) {
  if (method !== "tools/call") return method !== "prompts/get";
  const args = params.arguments;
  switch (params.name) {
    case "admetos_search": {
      const reads = args?.reads ?? args?.ticketReads;
      return Array.isArray(reads) && reads.every(name => names.has(name));
    }
    case "admetos_describe": return args.name.startsWith("admetos_") || names.has(args.name);
    case "admetos_read": return names.has(args.name);
    case "admetos_read_group": return args.reads.every(row => names.has(row.name));
    default: return false;
  }
}

export function ticketGuard({ names, guide, selection }, send, sensitive = []) {
  if (!Array.isArray(names) || names.length !== 4 || !guide?.uri ||
      (selection !== undefined && (!Array.isArray(selection) || !selection.length))) throw Error("Missing ticket profile");
  const profile = { names, guide, selection: selection && new Set(selection) };
  let ready, closed = false, pending = false;
  const mismatch = id => Response.json({ jsonrpc: "2.0", id,
    error: { code: -32001, message: "Ticket connection unavailable. Stop and check the reviewed deployment and credential." } });
  async function post(init, message) {
    const { id, method, params } = message;
    // No writes, notifications, automatic retries or unlisted calls. A
    // successful menu check proves compatibility only for this process.
    if (id === undefined) return new Response(null, { status: 202 });
    if (closed) return mismatch(id);
    const call = method === "tools/call", list = method === "tools/list";
    if ((call && !ready) || (list && pending) || !permitted(method, params, ready, profile) ||
        (profile.selection && !selected(profile.selection, method, params)) ||
        sensitive.some(value => init.body.includes(value))) {
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32602,
        message: "Request not sent. Load the guarded ticket menu and use only permitted requests with matching guards." } });
    }
    if (list) { ready = undefined; pending = true; }
    try {
      const response = await send(init, message);
      if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400) ||
          response.status >= 500) closed = true;
      if (call || [401, 403, 429].includes(response.status)) return response;
      const result = await metadata(response, id, method, sensitive, profile);
      if (closed) return mismatch(id);
      if (list) ready = result.offered;
      return result.response;
    } catch {
      closed = true;
      if (call) throw Error(); // The action outcome may be unknown.
      return mismatch(id);
    } finally { if (list) pending = false; }
  }
  return post;
}
