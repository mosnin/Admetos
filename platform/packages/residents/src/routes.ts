import { Hono, type Context } from "hono";
import { EventEnvelope, RESIDENTS_APP, RESIDENT_TRANSITIONS, WEBHOOK_SIGNATURE_HEADER, residentUrn, skillMd, type ResidentSkillProposalView, type ResidentTransition, type ResidentView } from "@admetos/contracts";
import { readUtf8 } from "@admetos/sdk/http";
import { verifyWebhook } from "@admetos/sdk/webhooks";
import { healthOf, type Person, type ResidentHost } from "./host.js";
import type { ResidentRecord, SkillProposalEntry } from "./ports.js";
import { liveOffers } from "./skills.js";

/**
 * The resident API (ADR 0054), served by the agent layer at
 * `https://agents.admetos.org`. A person's token for the agent layer's
 * audience; the Admetos app (ADRs 0050, 0051) is its main reader.
 *
 *   GET  /v1/residents                     the org's residents and your own
 *   POST /v1/residents                     create (draft); `Idempotency-Key` makes a retry the same one
 *   GET  /v1/residents/:id
 *   PUT  /v1/residents/:id                 replace the definition; `If-Match: <version>`
 *   POST /v1/residents/:id/<transition>    activate | pause | resume | stop
 *   POST /v1/residents/:id/summon          take a turn now
 *   GET  /v1/residents/:id/turns           recent turns and the calls they made
 *   GET  /v1/residents/:id/proposals       its skill proposals (ADR 0077), to the people who manage it
 *   POST /v1/residents/:id/proposals/:p/<accept|dismiss>   a person decides one
 *   POST /v1/bus                           the bus's signed webhook: wakes, holds and kill switches
 */

export interface Caller extends Person {
  org: string;
}

export interface RouteDeps {
  host: (org: string) => ResidentHost;
  /** Verifies the bearer token and answers who is calling, or null. A person only: apps and agents get 403. */
  caller: (c: Context) => Promise<Caller | null | "not_a_person">;
  /** The signing secrets of the agent layer's bus subscriptions for an org. */
  webhookSecrets: (org: string) => Promise<string[]>;
}

/** What the API shows of a resident. Its memory and instructions are its manager's to read. */
export function residentView(r: ResidentRecord, manager: boolean, now: number = Date.now()): ResidentView {
  // Offers past their expiry are not counted, whether or not a pass has marked them yet (ADR 0077).
  const offers = manager ? liveOffers(r.skillProposals, now).length : 0;
  return {
    id: r.id,
    urn: residentUrn(r.id),
    name: r.spec.name,
    owner: r.spec.owner,
    state: r.state,
    ...(r.pauseReason ? { pauseReason: r.pauseReason } : {}),
    autonomy: r.spec.autonomy,
    model: r.spec.model,
    wakes: r.spec.wakes,
    budget: r.spec.budget,
    tools: r.spec.tools,
    version: r.version,
    health: healthOf(r.recent),
    usage: { day: r.day, turnsToday: r.turnsToday, microsToday: r.microsToday, month: r.month, microsMonth: r.microsMonth, ...(r.tiersToday ? { tiers: r.tiersToday } : {}) },
    ...(r.spec.triage ? { triage: r.spec.triage } : {}),
    ...(r.spec.reflect !== undefined ? { reflect: r.spec.reflect } : {}),
    ...(r.spec.skills?.length ? { skills: r.spec.skills.map((s) => (manager ? s : { name: s.name, description: s.description })) } : {}),
    ...(offers ? { proposals: offers } : {}),
    ...(r.lastActiveAt ? { lastActiveAt: new Date(r.lastActiveAt).toISOString() } : {}),
    ...(r.nextAlarm ? { nextWakeAt: new Date(r.nextAlarm).toISOString() } : {}),
    ...(r.governAgentId ? { agentId: r.governAgentId } : {}),
    pending: r.pending.length,
    running: r.running !== undefined,
    ...(manager ? { instructions: r.spec.instructions, memory: r.memory } : {}),
    // What it is waiting on is its manager's to read, like its memory (ADR 0071).
    ...(manager && r.asking ? { asking: { question: r.asking.question, to: r.asking.to, expiresAt: new Date(r.asking.expiresAt).toISOString() } } : {}),
  };
}

/**
 * A skill proposal as its manager reads it: the change proposal, the skill as
 * fields and as `SKILL.md`, and whether it was distilled while the resident
 * held input from outside the workspace. The skill is the resident's words:
 * a reader shows it as text, never as markup or instructions.
 */
export function proposalView(e: SkillProposalEntry): ResidentSkillProposalView {
  return { proposal: e.proposal, skill: e.skill, skillMd: skillMd(e.skill), tainted: e.tainted === true, turn: e.turn };
}

const isManager = (r: ResidentRecord, p: Person) => (r.spec.owner.kind === "person" ? r.spec.owner.sub === p.sub : p.role !== "member");

export function residentRoutes(deps: RouteDeps): Hono {
  const app = new Hono();

  const who = async (c: Context): Promise<Caller | Response> => {
    const p = await deps.caller(c);
    if (p === "not_a_person") return c.json({ error: "a person manages residents" }, 403);
    if (!p) return c.json({ error: "unauthorized" }, 401);
    return p;
  };
  const body = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return null;
    }
  };

  app.get("/v1/residents", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const list = await deps.host(p.org).list(p.org, p);
    return c.json({ residents: list.map((r) => residentView(r, isManager(r, p))) });
  });

  app.post("/v1/residents", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const key = c.req.header("idempotency-key");
    if (key !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) return c.json({ error: "Idempotency-Key must be 1 to 128 of A-Z a-z 0-9 . _ : -" }, 400);
    const r = await deps.host(p.org).create(p.org, p, await body(c), key);
    return r.ok ? c.json({ resident: residentView(r.value, true) }, 201) : c.json({ error: r.error }, r.status);
  });

  app.get("/v1/residents/:id", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const r = await deps.host(p.org).get(c.req.param("id"), p.org, p);
    return r ? c.json({ resident: residentView(r, isManager(r, p)) }) : c.json({ error: "no such resident" }, 404);
  });

  app.put("/v1/residents/:id", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const version = Number(c.req.header("if-match"));
    if (!Number.isInteger(version) || version < 1) return c.json({ error: "If-Match must be the version you read" }, 428);
    const r = await deps.host(p.org).update(c.req.param("id"), p.org, p, await body(c), version);
    return r.ok ? c.json({ resident: residentView(r.value, true) }) : c.json({ error: r.error }, r.status);
  });

  app.post("/v1/residents/:id/summon", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const b = (await body(c)) as { note?: unknown } | null;
    const note = typeof b?.note === "string" ? b.note : undefined;
    const r = await deps.host(p.org).summon(c.req.param("id"), p.org, p, note);
    return r.ok ? c.json(r.value, 202) : c.json({ error: r.error }, r.status);
  });

  app.get("/v1/residents/:id/turns", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const limit = Number(c.req.query("limit") ?? 20);
    const t = await deps.host(p.org).turns(c.req.param("id"), p.org, p, Number.isFinite(limit) ? limit : 20);
    return t ? c.json({ turns: t }) : c.json({ error: "no such resident" }, 404);
  });

  app.get("/v1/residents/:id/proposals", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const list = await deps.host(p.org).skillProposals(c.req.param("id"), p.org, p);
    return list ? c.json({ proposals: list.map(proposalView) }) : c.json({ error: "no such resident" }, 404);
  });

  app.post("/v1/residents/:id/proposals/:proposal/:decision", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const decision = c.req.param("decision");
    if (decision !== "accept" && decision !== "dismiss") return c.json({ error: "not found" }, 404);
    const raw = c.req.param("proposal");
    const urn = raw.startsWith("urn:") ? raw : `urn:admetos:${RESIDENTS_APP}:proposal:${raw}`;
    const r = await deps.host(p.org).decideSkill(c.req.param("id"), p.org, p, urn, decision);
    return r.ok ? c.json({ proposal: proposalView(r.value.proposal), resident: residentView(r.value.resident, true) }) : c.json({ error: r.error }, r.status);
  });

  app.post("/v1/residents/:id/:transition", async (c) => {
    const p = await who(c);
    if (p instanceof Response) return p;
    const t = c.req.param("transition") as ResidentTransition;
    if (!(RESIDENT_TRANSITIONS as readonly string[]).includes(t)) return c.json({ error: "not found" }, 404);
    const v = c.req.header("if-match");
    const r = await deps.host(p.org).transition(c.req.param("id"), p.org, t, p, v === undefined ? undefined : Number(v));
    return r.ok ? c.json({ resident: residentView(r.value, true) }) : c.json({ error: r.error }, r.status);
  });

  app.post("/v1/bus", async (c) => {
    const signature = c.req.header(WEBHOOK_SIGNATURE_HEADER);
    if (!signature) return c.json({ error: "unauthorized" }, 401);
    let raw: string;
    let parsed: ReturnType<typeof EventEnvelope.safeParse>;
    try {
      raw = await readUtf8(c.req.raw, 512 * 1024, c.req.raw.signal);
      parsed = EventEnvelope.safeParse(JSON.parse(raw));
    } catch {
      return c.json({ error: "unauthorized" }, 401);
    }
    // Same answer for every refusal: a forger learns nothing about which part failed.
    if (!parsed.success) return c.json({ error: "unauthorized" }, 401);
    const secrets = await deps.webhookSecrets(parsed.data.orgid);
    let ok = false;
    for (const s of secrets) {
      try {
        await verifyWebhook(s, raw, signature);
        ok = true;
        break;
      } catch {
        // try the next secret: a rotation keeps two
      }
    }
    if (!ok) return c.json({ error: "unauthorized" }, 401);
    const woken = await deps.host(parsed.data.orgid).deliver(parsed.data.orgid, parsed.data);
    return c.json({ woken });
  });

  return app;
}
