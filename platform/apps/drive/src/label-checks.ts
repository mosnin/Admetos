import type { AssistCommand, AssistReplies, LabelIdea } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { throttle } from "./core/throttle.js";
import { currentActor } from "./current.js";

type Action = Extract<AssistCommand, { op: "startLabelChecks" | "stopLabelChecks" | "checkLabels" }>;
type Suggest = (d: Drive, p: Person, a: Extract<AssistCommand, { op: "suggestLabels" }>) => Promise<{ items: LabelIdea[] }>;
type RecordRow = { id: string; version: string; name: string };
const expired = () => new DriveError("conflict", "The label preference changed. Refresh before continuing.");
const duration = 30 * 86400000;
const perPage = 5;
export async function labelChecks(d: Drive, p: Person, a: Action, suggest: Suggest): Promise<AssistReplies[Action["op"]]> {
  const active = await currentActor(d, p);
  if (active?.kind !== "person") throw new DriveError("forbidden", "Sign in as a Files editor");
  const { orgId: org, userId: user } = active;
  const now = d.now(),
    from = now - duration;
  if (a.op === "startLabelChecks" || a.op === "stopLabelChecks") {
    const enable = a.op === "startLabelChecks",
      id = enable ? crypto.randomUUID() : a.watch;
    const query = enable
      ? d.db
          .prepare(
            `INSERT OR IGNORE INTO files_label_watch(org_id,user_id,id,label_id,suggested,enabled_at)
       SELECT ?1,?2,?3,l.id,?5,?6 FROM files_label l
       WHERE l.org_id=?1 AND l.id=?4 AND EXISTS(SELECT 1 FROM json_each(l.choices) WHERE value=?5)
       AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)`,
          )
          .bind(org, user, id, a.label, a.value, now)
      : d.db.prepare("DELETE FROM files_label_watch WHERE org_id=? AND user_id=? AND id=?").bind(org, user, id);
    const [result] = await d.db.batch([
      query,
      auditStmt(
        d,
        org,
        actorOf(active),
        enable ? "classification.enabled" : "classification.disabled",
        user,
        {},
        { when: "changes()=1", args: [] },
      ),
    ]);
    if (!result?.meta.changes) throw expired();
    return { watch: enable ? id : null };
  }
  const read = () =>
    d.db
      .prepare("SELECT label_id label,suggested,correct,incorrect FROM files_label_watch WHERE org_id=? AND user_id=? AND id=?")
      .bind(org, user, a.watch)
      .first<{ label: string; suggested: string; correct: number; incorrect: number }>();
  const config = await read();
  if (!config) throw expired();
  await throttle(d, active, "label-checks", 480);
  const rows = async (review: number) =>
    (
      await d.db
        .prepare(
          `SELECT q.file_id id,q.version_id version,f.name FROM files_label_check q JOIN file f ON f.id=q.file_id AND f.org_id=?1
     WHERE q.watch_id=?2 AND q.review=?3 AND q.received>=?4
     ORDER BY q.received,q.version_id LIMIT ?5`,
        )
        .bind(org, a.watch, review, from, perPage + 1)
        .all<RecordRow>()
    ).results;
  const check = async (candidates: RecordRow[], queued: boolean) => {
    const page = candidates.slice(0, perPage);
    if (!page.length) return [];
    const result = await suggest(d, active, {
      op: "suggestLabels",
      label: config.label,
      files: page.map(({ id, version }) => ({ id, version })),
    });
    const items: AssistReplies["checkLabels"]["items"] = [];
    const write = [];
    for (const [index, row] of page.entries()) {
      const idea = result.items[index]!;
      const keep = idea.result && !idea.result.dismissed && idea.result.previous === null;
      if (!keep) {
        write.push(
          d.db
            .prepare("DELETE FROM files_label_check WHERE watch_id=? AND version_id=? AND review=?")
            .bind(a.watch, row.version, queued ? 0 : 1),
        );
      } else {
        if (queued)
          write.push(
            d.db.prepare("UPDATE files_label_check SET review=1 WHERE watch_id=? AND version_id=? AND review=0").bind(a.watch, row.version),
          );
        items.push({
          ...row,
          reason: idea.reason,
          confidence: idea.result!.confidence,
          partial: idea.result!.partial,
          protected: idea.result!.protected,
        });
      }
    }
    if (write.length) await d.db.batch(write);
    return items;
  };
  // Each response is computed fresh. A stored queue bit is never evidence of
  // current access or the present contents of an object.
  const queue = await rows(0);
  const classified = a.process ? await check(queue, true) : [];
  if (a.quiet) {
    const review = await d.db
      .prepare("SELECT 1 FROM files_label_check WHERE watch_id=? AND review=1 AND received>=? LIMIT 1")
      .bind(a.watch, from)
      .first();
    const final = await read();
    if (!final) throw expired();
    return { ...final, items: [], more: !!review, pending: queue.length > (a.process ? perPage : 0) };
  }
  const available = await rows(1);
  // The first page may include uploads just checked above. Do not read
  // their R2 objects twice. Never reuse an assessment across requests.
  const first = available.slice(0, perPage);
  const recent = (row: RecordRow) => classified.find((v) => v.version === row.version && v.name === row.name);
  const previous = await check(first.filter((row) => !recent(row)), false);
  const shown = first.flatMap((row) => recent(row) ?? previous.find((v) => v.version === row.version) ?? []);
  const fresh = await currentActor(d, active);
  if (fresh?.kind !== "person" || fresh.role !== active.role) throw expired();
  const final = await read();
  if (!final) throw expired();
  // A simultaneous opt-out, decision, trash or replacement invalidates
  // the suggestion. Don't surface the old title in the response.
  const current = shown.length
    ? (
        await d.db
          .prepare(
            `SELECT q.version_id version,f.name FROM files_label_check q JOIN file f ON f.id=q.file_id AND f.org_id=?
      WHERE q.watch_id=? AND q.review=1 AND q.version_id IN(SELECT value FROM json_each(?))
      AND f.version_id=q.version_id AND f.trashed_at IS NULL AND f.scan='clean'`,
          )
          .bind(org, a.watch, JSON.stringify(shown.map((v) => v.version)))
          .all<{ version: string; name: string }>()
      ).results
    : [];
  const items = shown.filter((v) => current.some((t) => t.version === v.version && t.name === v.name));
  return { ...final, items, more: available.length > perPage, pending: queue.length > (a.process ? perPage : 0) };
}

export async function expireChecks(d: Drive) {
  await d.db
    .prepare(
      "DELETE FROM files_label_check WHERE rowid IN (SELECT rowid FROM files_label_check WHERE received<? ORDER BY received LIMIT 1000)",
    )
    .bind(d.now() - duration)
    .run();
}
