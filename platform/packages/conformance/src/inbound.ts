import { ACCOUNTS_EVENT_TYPES, accountsUrn, canonicalJson, type AccountsEventType, type AppManifest, type EventEnvelope } from "@admetos/contracts";
import { createEvent, signWebhook } from "@admetos/sdk";
import { deliver, domainState, envelopeOf, hmacHex, is2xx, sameState, secretFor, signatureEvent, subscribesTo, SIGNATURE_WINDOW_SECONDS, type Check } from "./check.js";
import { TEST_ORG } from "./issuer.js";
import type { AppUnderTest, MemberRole } from "./index.js";

/**
 * The inbound half: how an app receives what the bus delivers. Signatures,
 * the freshness window, redelivery, per-subject order (ADR 0024), and the
 * Accounts lifecycle events that end or narrow access (specs/events.md).
 */

const now = () => Math.floor(Date.now() / 1000);

/** The other workspace the cross-org check names. The app holds nothing in it. */
export const OTHER_ORG_ID = "org_conformance_other";

function accountsEvent(type: AccountsEventType, envelopeOrg: string, userId: string, data: Record<string, unknown>): EventEnvelope {
  return createEvent({ source: "adm://accounts", type, subject: accountsUrn("person", userId), orgid: envelopeOrg, actortype: "system", actorid: "accounts", data });
}

const removed = (envelopeOrg: string, dataOrg: string, userId: string, role: MemberRole, reason: "removed" | "left" = "removed") =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberRemoved, envelopeOrg, userId, { org: dataOrg, memberId: `mem_${userId}`, userId, role, reason, by: reason === "left" ? userId : "usr_conformance_admin" });
const roleChanged = (envelopeOrg: string, dataOrg: string, userId: string, role: MemberRole, previousRole: MemberRole) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberRoleChanged, envelopeOrg, userId, { org: dataOrg, memberId: `mem_${userId}`, userId, role, previousRole, by: "usr_conformance_admin" });
const erased = (envelopeOrg: string, dataOrg: string, userId: string) => accountsEvent(ACCOUNTS_EVENT_TYPES.personErased, envelopeOrg, userId, { org: dataOrg, userId, by: userId });

/** Deliver and say what went wrong when the app does not acknowledge it. */
async function deliverOk(app: AppUnderTest, event: EventEnvelope, what: string): Promise<string | null> {
  const status = await deliver(app, event);
  return is2xx(status) ? null : `${what} got ${status}; the bus would retry it and then dead-letter it`;
}

/**
 * The people the lifecycle checks seed. Every name part is distinctive and
 * belongs to one person, so a search for a part of one never finds another,
 * or a word the app uses for itself.
 */
const PEOPLE = {
  removed: ["Wilhelmina", "Ashcombe"],
  demoted: ["Bartholomew", "Fenwicke"],
  erased: ["Ysolde", "Brackenridge"],
  crossorg: ["Peregrine", "Holloway"],
} as const;

const person = (key: keyof typeof PEOPLE) => {
  const [givenName, familyName] = PEOPLE[key];
  return { name: `${givenName} ${familyName}`, givenName, familyName, email: `${givenName}.${familyName}@conformance.invalid`.toLowerCase() };
};

/** The parts of a name a search looks for on their own: words of three letters or more. */
const nameParts = (name: string) => name.split(/\s+/).filter((p) => p.length >= 3);

const needsLifecycle = (type: AccountsEventType) => ({
  notFor: (m: AppManifest) => (subscribesTo(m, type) ? null : `the manifest does not subscribe to ${type}`),
  required: (m: AppManifest) => (subscribesTo(m, type) ? `subscribes to ${type}` : null),
});

const LIFECYCLE = [ACCOUNTS_EVENT_TYPES.memberRemoved, ACCOUNTS_EVENT_TYPES.memberRoleChanged, ACCOUNTS_EVENT_TYPES.personErased] as const;

export const INBOUND_CHECKS: Check[] = [
  {
    // A wrong secret, a malformed header and a header without its timestamp all fail verification.
    id: "webhook.bad-signature-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const event = signatureEvent(app, m);
      const body = JSON.stringify(event);
      const t = now();
      const headers = [
        await signWebhook("whsec_conformance_not_the_secret", body, t),
        "t=yesterday,v1=deadbeef",
        `v1=${await hmacHex(await secretFor(app, event), `${t}.${body}`)}`,
      ];
      const problems: string[] = [];
      for (const [i, h] of headers.entries()) {
        const status = await app.receiveWebhook!(body, { "admetos-signature": h, "content-type": "application/json" });
        if (status < 400) problems.push(`${["wrong secret", "malformed header", "no timestamp"][i]} got ${status}`);
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A delivery captured and sent again after the window closes, or one dated ahead of it, is a replay.
    id: "webhook.replay-outside-window-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const problems: string[] = [];
      for (const [label, offset] of [["signed 10 minutes ago", -600], ["signed 10 minutes ahead", 600]] as const) {
        const status = await deliver(app, signatureEvent(app, m), { at: now() + offset });
        if (status < 400) problems.push(`${label} got ${status} (the window is ${SIGNATURE_WINDOW_SECONDS} s)`);
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // Delivery is at least once: the same (org, event id) again, freshly signed, is acknowledged and changes nothing,
    // even after a person in the app changed what the first delivery did (undoInbound).
    id: "webhook.redelivery-idempotent",
    needs: ["receiveWebhook", "webhookSecret", "inboundEvent", "snapshot"],
    async run(app, _iss, _appId, m) {
      const e = envelopeOf(await app.inboundEvent!(), "inboundEvent");
      if (typeof e === "string") return e;
      if (!subscribesTo(m, e.type)) return `inboundEvent type ${e.type} is not in events.subscribes`;
      const before = await domainState(app);
      const first = await deliver(app, e);
      if (!is2xx(first)) return `first delivery got ${first}`;
      let after = await domainState(app);
      if (sameState(before, after)) return `the first delivery changed nothing${app.bookkeeping?.length ? " outside bookkeeping" : ""}, so a redelivery cannot be told apart: inboundEvent must return an event the app acts on`;
      if (app.undoInbound) {
        await app.undoInbound(e);
        const undone = await domainState(app);
        if (sameState(after, undone)) return "undoInbound changed nothing, so a redelivery that applies the event again cannot show";
        after = undone;
      }
      const again = await deliver(app, e, { at: now() - 30 });
      if (!is2xx(again)) return `redelivery got ${again}; acknowledge a duplicate so the bus stops retrying it`;
      if (sameState(after, await domainState(app))) return null;
      return app.undoInbound
        ? `redelivery of (${e.orgid}, ${e.id}) applied the event again over the change undoInbound made; record each (org, event id) and skip a repeat`
        : `redelivery of (${e.orgid}, ${e.id}) changed the app's state`;
    },
  },
  {
    // With ordering declared, the same events for one record, numbered by subjectseq as the bus numbers them,
    // delivered out of order (and one twice) end in the same state.
    id: "webhook.out-of-order-converges",
    needs: ["receiveWebhook", "webhookSecret", "ordering"],
    async run(app, _iss, _appId, m) {
      const runs: EventEnvelope[][] = [];
      for (const key of ["conformance-a", "conformance-b"]) {
        const raw = await app.ordering!.events(key);
        const events: EventEnvelope[] = [];
        for (const [i, r] of raw.entries()) {
          const e = envelopeOf(r, `ordering.events("${key}")[${i}]`);
          if (typeof e === "string") return e;
          if (!subscribesTo(m, e.type)) return `${e.type} is not in events.subscribes`;
          events.push({ ...e, subjectseq: i + 1 });
        }
        if (events.length < 3) return `ordering.events("${key}") returned ${events.length} events; give at least three for one record`;
        if (!events[0]!.subject || events.some((e) => e.subject !== events[0]!.subject)) return `ordering.events("${key}") must name one record in every event's subject`;
        runs.push(events);
      }
      const [a, b] = runs as [EventEnvelope[], EventEnvelope[]];
      const subjectA = a[0]!.subject!;
      const subjectB = b[0]!.subject!;
      if (subjectA === subjectB) return "ordering.events must give a different record for each key";
      if (a.length !== b.length) return "ordering.events must give the same sequence for each key";
      if (new Set([...a, ...b].map((e) => e.id)).size !== a.length * 2) return "ordering.events must give every event its own id";

      const before = await app.ordering!.state(subjectA);
      const fail = await deliverAll(app, a);
      if (fail) return `in order: ${fail}`;
      const stateA = await app.ordering!.state(subjectA);
      if (sameState(before, stateA)) return "delivering the events in order changed nothing for the record";
      // First event, then the rest newest first, then one of them again: every reorder a retrying bus can produce.
      const shuffled = [b[0]!, ...b.slice(1).reverse(), b[1]!];
      const failB = await deliverAll(app, shuffled);
      if (failB) return `out of order: ${failB}`;
      const stateB = await app.ordering!.state(subjectB);
      const want = canonicalJson(stateA);
      const got = canonicalJson(stateB).replaceAll(subjectB, subjectA).replaceAll("conformance-b", "conformance-a");
      return want === got ? null : `out of order the record ended as ${got}, in order as ${want}`;
    },
  },
  {
    id: "lifecycle.member-removed-ends-access",
    needs: ["receiveWebhook", "webhookSecret", "members"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.memberRemoved),
    async run(app) {
      const userId = "usr_conformance_removed";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "member", ...person("removed") });
      if ((await app.members!.role(TEST_ORG.id, userId)) !== "member") return "members.seed did not make the person a member, so removal cannot be checked";
      const problem = await deliverOk(app, removed(TEST_ORG.id, TEST_ORG.id, userId, "member"), "member.removed");
      if (problem) return problem;
      const role = await app.members!.role(TEST_ORG.id, userId);
      return role === null ? null : `after member.removed the person still holds ${role}`;
    },
  },
  {
    // A role change sets exactly the role Accounts names, and never creates a membership the app does not hold.
    id: "lifecycle.role-change-never-widens",
    needs: ["receiveWebhook", "webhookSecret", "members"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.memberRoleChanged),
    async run(app) {
      const userId = "usr_conformance_demoted";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "admin", ...person("demoted") });
      const problems: string[] = [];
      const p1 = await deliverOk(app, roleChanged(TEST_ORG.id, TEST_ORG.id, userId, "member", "admin"), "member.role_changed");
      if (p1) return p1;
      const demoted = await app.members!.role(TEST_ORG.id, userId);
      if (demoted !== "member") problems.push(`admin demoted to member holds ${demoted}`);
      const stranger = "usr_conformance_stranger";
      await deliver(app, roleChanged(TEST_ORG.id, TEST_ORG.id, stranger, "owner", "member"));
      const granted = await app.members!.role(TEST_ORG.id, stranger);
      if (granted !== null) problems.push(`a role change for a person the app never held made them ${granted}`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // The person's name, each part of it and their address are gone from everything the app holds; the work they did stays.
    id: "lifecycle.person-erased-replaces-names",
    needs: ["receiveWebhook", "webhookSecret", "members", "snapshot"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.personErased),
    async run(app, _iss, _appId, m) {
      const userId = "usr_conformance_erased";
      const who = person("erased");
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "member", ...who });
      const names = [who.name, ...nameParts(who.name)];
      // The whole snapshot, bookkeeping included: a name is no more allowed in a ledger than anywhere else.
      const found = (s: unknown, xs: string[], without = "") => {
        const text = JSON.stringify(s ?? null).toLowerCase().replaceAll(without, "");
        return xs.filter((x) => text.includes(x.toLowerCase()));
      };
      // The name itself, not its letters inside the email address.
      if (!found(await app.snapshot!(), names, who.email).length) return `the snapshot does not show the seeded person's name (${who.name}, or ${who.givenName} or ${who.familyName} alone), so erasure cannot be checked: members.seed must store the name as sign-in does`;
      const work = await app.members!.workRecords(TEST_ORG.id);
      if (work < 1) return "members.seed must give the person one work record, so its survival can be checked";
      if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.memberRemoved)) {
        const p = await deliverOk(app, removed(TEST_ORG.id, TEST_ORG.id, userId, "member", "left"), "member.removed");
        if (p) return p;
      }
      const p = await deliverOk(app, erased(TEST_ORG.id, TEST_ORG.id, userId), "person.erased");
      if (p) return p;
      const problems: string[] = [];
      const left = found(await app.snapshot!(), [...names, who.email]);
      if (left.length) problems.push(`still holds ${left.join(" and ")}`);
      const kept = await app.members!.workRecords(TEST_ORG.id);
      if (kept < work) problems.push(`work records went from ${work} to ${kept}; erasure replaces names and keeps the work`);
      const role = await app.members!.role(TEST_ORG.id, userId);
      if (role !== null) problems.push(`the erased person still holds ${role}`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A lifecycle payload whose data.org is not the envelope's org is ignored, whichever of the two is the app's.
    id: "lifecycle.cross-org-ignored",
    needs: ["receiveWebhook", "webhookSecret", "members", "snapshot"],
    notFor: (m) => (LIFECYCLE.some((t) => subscribesTo(m, t)) ? null : "the manifest subscribes to no Accounts lifecycle event"),
    required: (m) => (LIFECYCLE.some((t) => subscribesTo(m, t)) ? "subscribes to Accounts lifecycle events" : null),
    async run(app, _iss, _appId, m) {
      const userId = "usr_conformance_crossorg";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "admin", ...person("crossorg") });
      const before = await domainState(app);
      const variants: [string, string][] = [
        [TEST_ORG.id, OTHER_ORG_ID],
        [OTHER_ORG_ID, TEST_ORG.id],
      ];
      for (const [envelopeOrg, dataOrg] of variants) {
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.memberRemoved)) await deliver(app, removed(envelopeOrg, dataOrg, userId, "admin"));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.memberRoleChanged)) await deliver(app, roleChanged(envelopeOrg, dataOrg, userId, "member", "admin"));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.personErased)) await deliver(app, erased(envelopeOrg, dataOrg, userId));
      }
      const problems: string[] = [];
      const role = await app.members!.role(TEST_ORG.id, userId);
      if (role !== "admin") problems.push(`the person's role became ${role}`);
      if (!sameState(before, await domainState(app))) problems.push(`the app's state changed${app.bookkeeping?.length ? ` outside bookkeeping (${app.bookkeeping.join(", ")})` : ""}`);
      return problems.length ? `a payload for another workspace was applied: ${problems.join("; ")}` : null;
    },
  },
];

/** Deliver in order as a retrying bus would: a delivery that is not acknowledged goes to the back, up to five attempts. */
async function deliverAll(app: AppUnderTest, events: EventEnvelope[]): Promise<string | null> {
  const queue = events.map((e) => ({ e, tries: 0 }));
  while (queue.length) {
    const next = queue.shift()!;
    const status = await deliver(app, next.e);
    if (is2xx(status)) continue;
    if (++next.tries >= 5) return `${next.e.type} (subjectseq ${next.e.subjectseq}) got ${status} five times`;
    queue.push(next);
  }
  return null;
}
