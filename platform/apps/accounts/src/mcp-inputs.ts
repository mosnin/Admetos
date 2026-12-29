import {
  MCP_INPUT_CHOICES, MCP_INPUT_LIMIT_COUNT, McpBoundary, McpToolLimit, Slug, canonicalJson,
  compareMcpToolLimits, mcpLimitFact, relaxesMcpInputLimits, validMcpInputLimits, type McpInputLimits,
} from "@admetos/contracts";
import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import { fitsEditableBoundary, saveBoundary } from "./mcp-boundaries.js";
import { inputRegistration } from "./mcp-directory.js";
import { permissionEditor, type PermissionEditor } from "./mcp-permissions.js";
import { safetyEditor, safetySelection } from "./mcp-safety.js";
import type { Sql } from "./limits.js";
import type { Db } from "./org.js";

type Product = PermissionEditor["apps"][number];
type Entry = McpInputLimits[number];
interface Group {
  fact: string; argument: string; type: McpToolLimit["type"]; values?: string[];
  tools: { name: string; effect: string }[];
}
const pageSize = 12;
const reviewSeconds = 300;

function groups(app: Product) {
  const byFact = new Map<string, Group>();
  for (const tool of app.tools) for (const { name } of tool.facts ?? []) {
    const fact = mcpLimitFact(tool, name);
    if (!fact) continue;
    const { argument, type } = fact;
    if (type === "urn" || type === "id") continue;
    const values = type === "enum" ? [...new Set(fact.values)].sort() : undefined;
    const key = JSON.stringify([name, argument, type, values]);
    const group = byFact.get(key) ?? { fact: name, argument, type, values, tools: [] } as Group;
    group.tools.push({ name: tool.name, effect: tool.effect });
    byFact.set(key, group);
  }
  const blocks: Group[] = [];
  for (const group of byFact.values()) {
    for (let i = 0; i < group.tools.length; i += MCP_INPUT_LIMIT_COUNT) {
      blocks.push({ ...group, tools: group.tools.slice(i, i + MCP_INPUT_LIMIT_COUNT) });
    }
  }
  return blocks;
}

export async function inputEditor(
  db: Db, store: Sql, actor: string, session: string, slug: string, choice: string,
  filter: { app?: string; after?: string; page?: string; savedOnly?: boolean },
) {
  if (!slug || !choice || choice.length > 300 || (filter.app && !Slug.safeParse(filter.app).success) ||
      (filter.after && (!Slug.safeParse(filter.after).success || filter.app))) return;
  const page = filter.page ?? "1";
  if (filter.page !== undefined && (!filter.app || !/^[1-9][0-9]{0,3}$/.test(page))) return;
  const directory = filter.savedOnly ? undefined :
    await permissionEditor(db, store, actor, slug, choice, filter.after, filter.app, {}, true);
  if (!filter.savedOnly && !directory) return;
  const editor = directory ? await safetySelection(store, actor, session, choice, directory)
    : await safetyEditor(db, store, actor, session, slug, choice);
  if (!editor || (directory && directory.selected.revision !== editor.selected.revision)) return;
  const current = directory?.apps.find(app => app.id === filter.app);
  const previous = editor.selected.boundary.inputLimits?.find(row => row.app === filter.app);
  const stale = !!previous && current?.binding !== previous.binding;
  const blocks = current ? groups(current) : [];
  const at = (Number(page) - 1) * pageSize;
  if (at && at >= blocks.length) return;
  return {
    ...editor, products: directory?.apps, next: directory?.next, parentInputs: directory?.parentInputs, requested: filter.app,
    current, previous, stale, renewable: !!current && !!previous && stale && validMcpInputLimits(current.tools, previous.rules),
    page: Number(page), groups: blocks.slice(at, at + pageSize), more: at + pageSize < blocks.length,
  };
}
export type InputEditor = NonNullable<Awaited<ReturnType<typeof inputEditor>>>;

type Fields = [string, string][];
const value = (form: URLSearchParams, key: string) => form.getAll(key).length === 1 ? form.get(key)! : "";

function setRules(e: InputEditor, form: URLSearchParams, fields: Fields) {
  const app = e.current;
  if (!app || e.stale) return;
  const tools = form.getAll("tool").sort();
  const fact = value(form, "fact");
  if (!tools.length || tools.length > MCP_INPUT_LIMIT_COUNT || new Set(tools).size !== tools.length) return;
  const group = e.groups.find(g => g.fact === fact && tools.every(t => g.tools.some(x => x.name === t)));
  if (!group) return;
  fields.push(["page", String(e.page)], ["fact", fact], ...tools.map((t): [string, string] => ["tool", t]));
  const { type } = group;
  let values: { max: number } | { allow: string[] };
  if (type === "amount" || type === "count") {
    const max = value(form, "max");
    if (!/^(0|[1-9][0-9]{0,15})$/.test(max) || !Number.isSafeInteger(Number(max))) return;
    fields.push(["max", max]);
    values = { max: Number(max) };
  } else if (type === "domain") {
    const allow = value(form, "domains").split(",").map(v => v.trim()).sort();
    if (allow.length > MCP_INPUT_CHOICES) return;
    fields.push(["domains", allow.join(", ")]);
    values = { allow };
  } else {
    const allow = form.getAll("allow").sort();
    if (!allow.length || allow.length > MCP_INPUT_CHOICES) return;
    fields.push(...allow.map((v): [string, string] => ["allow", v]));
    values = { allow };
  }
  const next = (e.previous?.rules ?? []).filter(r => r.name !== fact || !tools.includes(r.tool));
  for (const tool of tools) {
    const rule = McpToolLimit.safeParse({ tool, name: fact, type, ...values });
    if (!rule.success) return;
    next.push(rule.data);
  }
  return next.sort(compareMcpToolLimits);
}

function proposed(e: InputEditor, form: URLSearchParams) {
  const action = value(form, "action"), app = value(form, "app");
  if (!app || app !== e.requested) return;
  const prior = e.previous;
  const fields: Fields = [["action", action], ["app", app]];
  let update: Entry | undefined;
  const remove = action === "remove" || action === "clear";
  if (remove) {
    if (!prior) return;
    fields.push(["binding", prior.binding]);
    if (action === "remove") {
      const tool = value(form, "tool"), fact = value(form, "fact");
      fields.push(["tool", tool], ["fact", fact]);
      const rules = prior.rules.filter(r => !(r.tool === tool && r.name === fact));
      if (rules.length === prior.rules.length) return;
      if (rules.length) update = { ...prior, rules };
    }
  } else {
    if (!e.current || (action !== "set" && (action !== "renew" || !e.renewable))) return;
    const { binding, tools } = e.current;
    fields.push(["binding", binding]);
    const rules = action === "renew" ? prior?.rules : setRules(e, form, fields);
    if (!rules || !validMcpInputLimits(tools, action === "renew" ? rules :
        rules.filter(r => r.name === value(form, "fact") && form.getAll("tool").includes(r.tool)))) return;
    update = { app, binding, rules };
  }
  if (value(form, "binding") !== (remove ? prior?.binding : e.current?.binding)) return;
  const { inputLimits: before, ...rest } = e.selected.boundary;
  const limits = (before ?? []).filter(r => r.app !== app);
  if (update) limits.push(update);
  const parsed = McpBoundary.safeParse({
    ...rest, ...(limits.length && { inputLimits: limits.sort((a, b) => a.app < b.app ? -1 : 1) }),
  });
  const boundary = parsed.data;
  if (!boundary || canonicalJson(boundary) === canonicalJson(e.selected.boundary) ||
      !fitsEditableBoundary(e.option.target, boundary)) return;
  return { app, action, remove, fields, update, boundary, relax: relaxesMcpInputLimits(before, boundary.inputLimits) };
}

export async function reviewInputs(store: Sql, e: InputEditor, form: URLSearchParams, secret: string) {
  const step = value(form, "step");
  if ((step !== "review" && step !== "apply") || value(form, "org") !== e.org.slug ||
      value(form, "target") !== e.option.value || value(form, "revision") !== String(e.selected.revision)) return;
  const draft = proposed(e, form);
  if (!draft) return;
  const { fields, boundary, relax, remove } = draft;
  const required = ["step", "org", "target", "revision", ...fields.map(([key]) => key)];
  if (step === "apply") required.push("proof", "until", ...(relax ? ["resume"] : []));
  if (form.size !== required.length || ![...new Set(required)].every(k =>
      form.getAll(k).length === required.filter(x => x === k).length)) return;
  const now = Math.floor(Date.now() / 1000);
  const until = step === "review" ? now + reviewSeconds : Number(value(form, "until"));
  if (!Number.isSafeInteger(until) || until <= now || until > now + reviewSeconds) return;
  const registration = !remove && e.current ? await inputRegistration(store, e.org.id, e.current) : undefined;
  if (!remove && !registration) return;
  const proof = await makeSignature(canonicalJson([
    "admetos.mcp.input-review/v1", e.actor, e.sessionId, e.org, e.option.value, e.option.target,
    e.option.label, e.option.via, e.selected.witness, e.selected.revision, e.selected.source,
    registration?.pin ?? null, fields, boundary.inputLimits ?? null, until,
  ]), secret);
  if (step === "apply" && (String(until) !== value(form, "until") || (relax && value(form, "resume") !== "yes") ||
      value(form, "proof").length !== proof.length || !constantTimeEqual(proof, value(form, "proof")))) return;
  return {
    ...draft, step, proof, until, check: registration?.check,
  };
}
export type InputReview = NonNullable<Awaited<ReturnType<typeof reviewInputs>>>;

export async function applyInputs(store: Sql, e: InputEditor, review: InputReview) {
  if (review.step !== "apply" || review.until <= Math.floor(Date.now() / 1000)) return false;
  const { revision, source, witness } = e.selected;
  return saveBoundary(store, e.org.id, e.actor, e.option.target, revision, review.boundary, {
    source, witness, control: "inputLimits", sessionId: e.sessionId, choice: e.option.value, until: review.until,
    inputEdit: { app: review.app, check: review.check },
  });
}
