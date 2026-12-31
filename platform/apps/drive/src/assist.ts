import type { AssistCommand, AssistReplies, DriveFile, LabelIdea, MoveIdea } from "@admetos/contracts";
import { permissions, restricted } from "./access/authority.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { planBulk } from "./items/bulk.js";
import { textOf } from "./storage/text.js";
import { labelChecks } from "./label-checks.js";
import { currentActor } from "./current.js";
import { reviewMove } from "./move-review.js";
import { isText } from "./sniff.js";

type Input<T extends AssistCommand["op"]> = Extract<AssistCommand, { op: T }>;
const denied = () => new DriveError("forbidden", "Sign in as a Files editor");
const missing = () => new DriveError("not_found", "Item unavailable");
const stale = () => new DriveError("conflict", "Refresh to review this version and current label");
const sampleLimit = 128 * 1024;
const limit = 20;
const tokenise = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu) ?? [];
const noise = new Set(
  "the and this new copy files final v1 v2 doc docx jpg jpeg mp4 png pdf txt xls xlsx ppt pptx of for in to from by as".split(" "),
);
const terms = (s: string) => [...new Set(tokenise(s).filter((t) => !noise.has(t)))];
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const bucket = (file: DriveFile) => {
  const ext = file.name.toLowerCase().split(".").at(-1) ?? "";
  if (/^image\//.test(file.mediaType)) return ["photos", "images", "pictures"];
  if (/^video\//.test(file.mediaType)) return ["videos", "movies", "footage"];
  if (/^audio\//.test(file.mediaType)) return ["audio", "recordings", "music"];
  if (/^(csv|xls[xm]?|ods|tsv)$/.test(ext)) return ["spreadsheets", "sheets", "tables"];
  if (/^(pptx?|odp|key)$/.test(ext)) return ["slides", "presentations", "decks"];
  if (/^(js|ts|tsx|jsx|py|rs|go|java|cpp|css|html|rb|kt|sql|sh|swift)$/.test(ext)) return ["code", "snippets", "source"];
  if (/^(zip|tar|tgz|gz|7z|rar|xz|bz2|tbz2?|txz)$/.test(ext)) return ["archives", "zips"];
  if (ext === "pdf") return ["pdf", "pdfs", "documents"];
  if (/^(md|docx?|txt|odt|rtf)$/.test(ext)) return ["documents", "docs"];
  return [];
};
function match(file: DriveFile, folder: string, requested?: string) {
  if (requested)
    return normalize(folder) === normalize(requested)
      ? { score: 100, confidence: "exact" as const, reason: "Folder name you entered" }
      : undefined;
  const name = terms(file.name.replace(/\.[a-z0-9]{1,8}$/i, ""));
  const topic = terms(folder);
  const shared = topic.filter((t) => name.includes(t));
  if (shared.length && shared.length === topic.length && shared.some((s) => s.length >= 3 && !/^\d+$/.test(s)))
    return { score: 50 + Math.min(shared.length, 16), confidence: "high" as const, reason: "Folder name in file name" };
  if (shared.length >= 2)
    return { score: 20 + Math.min(shared.length, 16), confidence: "medium" as const, reason: "Several words in common" };
  if (bucket(file).includes(normalize(folder))) return { score: 8, confidence: "medium" as const, reason: "File type matches folder" };
  return;
}
const scope = (file: DriveFile, p: Person) =>
  file.orgId === p.orgId && file.space.kind !== "app" && (file.space.kind !== "private" || file.space.userId === p.userId);
async function moves(d: Drive, p: Person, a: Input<"suggestMoves">): Promise<AssistReplies["suggestMoves"]> {
  const visible = await visiblePage(
    d,
    p,
    a.files.map((t) => t.id),
  );
  const folders = new Map<string, { id: string; name: string; limited_id: string | null }[]>();
  const items: MoveIdea[] = [];
  const pathSeen = new Map<string, boolean>();
  for (const t of a.files) {
    const entry = visible.get(t.id);
    const file = entry?.file;
    const skip = (reason: string) => items.push({ ...t, reason });
    if (!file || !entry.writable || file.versionId !== t.version || !scope(file, p)) {
      skip("Changed or outside your writable spaces");
      continue;
    }
    const kind = file.space.kind;
    const ref = file.space.kind === "private" ? p.userId : file.space.kind === "team" ? file.space.teamId : "";
    const key = kind + ":" + ref;
    let candidates = folders.get(key);
    if (!candidates) {
      // This pool stays server-side. Check the proposed folder and EVERY
      // ancestor before returning names, counts, or a valid plan.
      const exact = !!a.folderName && /^[\x20-\x7e]+$/.test(a.folderName);
      const { results } = await d.db
        .prepare(
          `SELECT id,name,limited_id FROM folder
        WHERE org_id=? AND space_kind=? AND space_ref=? AND trashed_at IS NULL ${exact ? "AND name=? COLLATE NOCASE" : ""}
        ORDER BY coalesce(updated_at,created_at) DESC,id LIMIT 1200`,
        )
        .bind(p.orgId, kind, ref, ...(exact ? [a.folderName!] : []))
        .all<{ id: string; name: string; limited_id: string | null }>();
      candidates = results;
      folders.set(key, candidates);
    }
    const limited = file.folderId
      ? (await d.db.prepare("SELECT limited_id FROM folder WHERE id=?").bind(file.folderId).first<{ limited_id: string | null }>())
          ?.limited_id
      : null;
    const options = candidates
      .filter((x) => x.limited_id === limited)
      .flatMap((x) => {
        const result = match(file, x.name, a.folderName);
        return result ? [{ ...x, ...result }] : [];
      })
      .sort((x, y) => y.score - x.score);
    const best = options[0];
    if (!best || options[1]?.score === best.score) {
      skip(a.folderName ? "Choose a unique writable folder in this space" : "No single clear match in recent folders");
      continue;
    }
    if (file.folderId === best.id) {
      skip("Already in the matching folder");
      continue;
    }
    const dest = await visibleItem(d, p, best.id);
    if (!dest?.folder || !dest.writable || dest.folder.name !== best.name) {
      skip("No single writable match");
      continue;
    }
    const check = await reviewMove(d, file.folderId, best.id, d.now());
    if (!check || !check.to || (file.folderId && !check.from)) {
      skip("Open Move to review the locations manually");
      continue;
    }
    const need = check.ancestors.filter((id) => !pathSeen.has(id));
    if (need.length) {
      const live = await visiblePage(d, p, need);
      for (const x of need) pathSeen.set(x, !!live.get(x)?.folder && !!live.get(x)?.writable);
    }
    if (check.ancestors.some((id) => !pathSeen.get(id))) {
      skip("Open Move to review the locations manually");
      continue;
    }
    try {
      const plan = await planBulk(
        d,
        p,
        { op: "move", files: [t.id], folderId: best.id },
        { seal: check.seal, name: file.name, version: t.version },
      );
      if (plan.count !== 1) {
        skip("Check the version and access again");
        continue;
      }
      const root = kind === "team" ? "Team files" : kind === "private" ? "Private files" : p.personal ? "My files" : "Workspace files";
      items.push({
        ...t,
        reason: best.reason,
        move: {
          confidence: best.confidence,
          from: check.from ? root + " / " + check.from : root,
          to: root + " / " + check.to,
          folder: best.id,
          add: check.add,
          remove: check.remove,
          plan: plan.plan,
          digest: plan.digest,
          count: 1,
          expiresAt: plan.expiresAt,
        },
      });
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      skip("Restricted or changed before review");
    }
  }
  return { items };
}

/** English-language indicators for human review. No inference of a person's
 * identity and no matched bytes or trained model leave the service. Avoid
 * high false-positive signals such as a number or an email address alone. */
export function sensitiveMarker(value: string) {
  const patterns: [RegExp, string, boolean][] = [
    [
      /^[ \t]{0,40}(?:strictly[ \t]+|company[ \t]+)?(?:confidential|restricted|internal use only)(?:[ \t]*$|[ .:\u2013-].{0,100}$)/im,
      "Confidentiality notice",
      true,
    ],
    [/\b(?:ssn|social security (?:number|no\.?))[\s:#=-]{1,12}\d{3}-\d\d-\d{4}\b/i, "Labeled government identifier", true],
    [
      /\b(?:passport|national id|tax id)(?: number| no\.?)?[\s:#=-]{1,12}(?=[A-Z0-9]{6,14}\b)(?=[A-Z0-9]*\d)[A-Z0-9]+/i,
      "Possible identity document",
      false,
    ],
    [
      /\b(?:card number|credit card|debit card|payment card|account number)[\s:#=-]{1,12}\d(?:[ -]?\d){7,18}\b/i,
      "Labeled financial details",
      true,
    ],
    [
      /\b(?:medical record number|patient id|patient number|health plan id)[\s:#=-]{1,12}[A-Z0-9-]{4,30}\b/i,
      "Possible health record",
      false,
    ],
    [
      /\b(?:password|api[_ -]?key|access[_ -]?token|client[_ -]?secret)\s{0,12}[:=]\s{0,12}["']?(?!example|sample|placeholder|redacted|your[_-]|changeme|undefined|null)[a-z0-9_!./+=-]{10,}/i,
      "Possible credential",
      false,
    ],
  ];
  for (const [pattern, reason, high] of patterns) {
    if (pattern.test(value)) return { reason, confidence: high ? ("high" as const) : ("medium" as const) };
  }
}
async function definition(d: Drive, p: Person, label: string) {
  const row = await d.db
    .prepare(
      `SELECT choices,EXISTS(SELECT 1 FROM files_data_rule WHERE org_id=?1 AND label=?2 AND mode='block') protected
   FROM files_label WHERE org_id=?1 AND id=?2`,
    )
    .bind(p.orgId, label)
    .first<{ choices: string; protected: number }>();
  if (!row) throw missing();
  return { mayChange: p.role !== "member" || !row.protected, options: JSON.parse(row.choices) as string[] };
}
async function labels(d: Drive, p: Person, a: Input<"suggestLabels">): Promise<AssistReplies["suggestLabels"]> {
  const label = await definition(d, p, a.label);
  const live = await visiblePage(
    d,
    p,
    a.files.map((t) => t.id),
  );
  const valid = a.files.filter((t) => live.get(t.id)?.writable && live.get(t.id)?.file?.versionId === t.version);
  const hidden = await restricted(
    d,
    p,
    p.orgId,
    valid.map((t) => t.id),
    ["copy", "download"],
  );
  const items: LabelIdea[] = [];
  for (const t of a.files) {
    const file = live.get(t.id)?.file;
    const skip = (reason: string) => items.push({ ...t, reason });
    if (!file || file.versionId !== t.version || file.space.kind === "app" || !live.get(t.id)?.writable || hidden.has(t.id)) {
      skip("Restricted or changed file");
      continue;
    }
    const row = await d.db
      .prepare(
        `SELECT v.object_key, (SELECT value FROM file_assignment WHERE org_id=?1 AND target_id=?2 AND label_id=?4) previous,
     EXISTS(SELECT 1 FROM files_classification_review WHERE org_id=?1 AND file_id=?2 AND version_id=?3 AND label_id=?4 AND reviewer=?5 AND state='dismiss') dismissed
     FROM file_version v WHERE org_id=?1 AND file_id=?2 AND id=?3 AND scan='clean'`,
      )
      .bind(p.orgId, t.id, t.version, a.label, p.userId)
      .first<{ object_key: string; previous: string | null; dismissed: number }>();
    if (!row) {
      skip("Version unavailable");
      continue;
    }
    const content = await textOf(d, row.object_key, file.mediaType, file.bytes, sampleLimit);
    const marker =
      sensitiveMarker(content?.text ?? "") ??
      (/\b(?:confidential|restricted|payroll|passports?)\b/i.test(file.name.replace(/_/g, " "))
        ? { reason: "Sensitive term in name", confidence: "medium" as const }
        : undefined);
    if (!marker) {
      skip(content ? "No indicator in the sample" : "No readable text sample");
      continue;
    }
    const checked = await visibleItem(d, p, t.id);
    if (
      !checked?.writable ||
      checked.file?.versionId !== t.version ||
      (await permissions(d, p, t.id)).denied.some((k) => k === "copy" || k === "download")
    ) {
      skip("Access changed");
      continue;
    }
    items.push({
      ...t,
      reason: marker.reason,
      result: {
        confidence: marker.confidence,
        partial: !content || content.truncated || !isText(file.mediaType),
        previous: row.previous,
        protected: !label.mayChange,
        dismissed: !!row.dismissed,
      },
    });
  }
  return { items };
}

async function review(d: Drive, p: Person, a: Input<"reviewLabel">) {
  const at = d.now(),
    { choice } = a;
  const current = await currentActor(d, p);
  if (current?.kind !== "person") throw denied();
  p = current;
  if (
    a.check &&
    (choice.kind === "undo" ||
      a.previous !== null ||
      (a.check.feedback === "correct" && choice.kind !== "apply") ||
      (a.check.feedback === "incorrect" && choice.kind !== "dismiss") ||
      (await permissions(d, p, a.id)).denied.some((v) => v === "download" || v === "copy"))
  )
    throw stale();
  const item = await visibleItem(d, p, a.id);
  if (!item?.file || item.file.space.kind === "app" || !item.writable || item.file.versionId !== a.version) throw stale();
  const label = await definition(d, p, a.label);
  const guard = `EXISTS(SELECT 1 FROM file WHERE org_id=?1 AND id=?2 AND version_id=?3 AND trashed_at IS NULL AND scan='clean')
  AND (SELECT value FROM file_assignment WHERE org_id=?1 AND target_id=?2 AND label_id=?4) IS ?5
  AND (?8 IS NULL OR EXISTS(
    SELECT 1 FROM files_label_check c JOIN files_label_watch w ON w.id=c.watch_id
    WHERE c.watch_id=?8 AND c.file_id=?2 AND c.version_id=?3 AND c.review=1
      AND c.received>=?7-2592000000 AND w.org_id=?1 AND w.user_id=?6 AND w.label_id=?4
      ${a.check?.feedback === "correct" ? "AND w.suggested=?11" : ""}
  ))`;
  const common = [p.orgId, a.id, a.version, a.label, a.previous, p.userId, at, a.check?.watch ?? null];
  let write: D1PreparedStatement;
  if (choice.kind === "dismiss" || choice.kind === "appeal") {
    write = d.db
      .prepare(
        `INSERT INTO files_classification_review(org_id,file_id,version_id,label_id,reviewer,state,updated_at)
   SELECT ?1,?2,?3,?4,?6,?9,?7 WHERE ${guard}
   ON CONFLICT(org_id,file_id,version_id,label_id,reviewer) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at
   WHERE state<>'appeal'`,
      )
      .bind(...common, choice.kind);
  } else {
    if (!label.mayChange) throw denied();
    if (choice.value !== null && !label.options.includes(choice.value)) throw stale();
    const safe =
      guard +
      ` AND (?9=1 OR NOT EXISTS(SELECT 1 FROM files_data_rule WHERE org_id=?1 AND label=?4 AND mode='block'))
    AND (?10 IS NULL OR EXISTS(SELECT 1 FROM file_assignment WHERE org_id=?1 AND target_id=?2 AND label_id=?4 AND updated_by=?6 AND updated_at=?10))`;
    const args = [...common, p.role === "member" ? 0 : 1, choice.kind === "undo" ? choice.at : null];
    write =
      choice.value === null
        ? d.db.prepare(`DELETE FROM file_assignment WHERE org_id=?1 AND target_id=?2 AND label_id=?4 AND ?7>0 AND ${safe}`).bind(...args)
        : d.db
            .prepare(
              `INSERT INTO file_assignment(org_id,target_id,label_id,value,updated_by,updated_at)
   SELECT ?1,?2,?4,?11,?6,?7 WHERE ${safe}
   ON CONFLICT(org_id,target_id,label_id) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
            )
            .bind(...args, choice.value);
  }
  // Record explicit feedback only after the guarded write and its audit
  // succeed. Dismissals without feedback are excluded from both counts.
  const feedback = a.check
    ? [
        d.db
          .prepare(`UPDATE files_label_watch SET correct=correct+?,incorrect=incorrect+? WHERE id=? AND changes()=1`)
          .bind(a.check.feedback === "correct" ? 1 : 0, a.check.feedback === "incorrect" ? 1 : 0, a.check.watch),
        d.db.prepare("DELETE FROM files_label_check WHERE watch_id=? AND version_id=? AND changes()=1").bind(a.check.watch, a.version),
      ]
    : [];
  const [result] = await d.db.batch([
    write,
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "classification." + choice.kind,
      a.id,
      { label: a.label, version: a.version },
      { when: "changes()=1", args: [] },
    ),
    ...feedback,
  ]);
  if (!result?.meta.changes) throw stale();
  return { at };
}
async function appeals(d: Drive, p: Person, offset: number): Promise<AssistReplies["classificationReview"]> {
  if (p.role === "member") throw denied();
  const { results } = await d.db
    .prepare(
      `SELECT r.file_id id,r.version_id version,r.label_id label,l.name labelName,r.reviewer by_user,r.updated_at at,a.value
 FROM files_classification_review r JOIN files_label l ON l.org_id=r.org_id AND l.id=r.label_id
 LEFT JOIN file_assignment a ON a.org_id=r.org_id AND a.label_id=r.label_id AND a.target_id=r.file_id
 WHERE r.org_id=? AND r.state='appeal' ORDER BY r.updated_at,r.file_id,r.reviewer,r.label_id,r.version_id LIMIT ? OFFSET ?`,
    )
    .bind(p.orgId, limit + 1, offset)
    .all<{ id: string; version: string; label: string; labelName: string; by_user: string; at: number; value: string | null }>();
  const more = results.length > limit;
  if (more) results.pop();
  const items = await visiblePage(
    d,
    p,
    results.map((r) => r.id),
  );
  return {
    items: results.flatMap(({ by_user, ...row }) => {
      const entry = items.get(row.id);
      return entry?.writable && entry.file
        ? [{ ...row, by: by_user, current: entry.file.versionId === row.version, name: entry.file.name }]
        : [];
    }),
    ...(more ? { next: offset + limit } : {}),
  };
}
export async function handleAssist(d: Drive, p: Person, a: AssistCommand): Promise<AssistReplies[keyof AssistReplies]> {
  if (p.guest || !canRead(p) || !canWrite(p)) throw denied();
  if ("files" in a && new Set(a.files.map((t) => t.id)).size !== a.files.length) throw new DriveError("invalid", "Choose distinct files");
  switch (a.op) {
    case "startLabelChecks":
    case "stopLabelChecks":
    case "checkLabels":
      return labelChecks(d, p, a, labels);
    case "suggestMoves":
      return moves(d, p, a);
    case "suggestLabels":
      return labels(d, p, a);
    case "reviewLabel":
      return review(d, p, a);
    case "classificationReview":
      return appeals(d, p, a.offset ?? 0);
    case "closeClassification": {
      if (p.role === "member" || !(await visibleItem(d, p, a.id))?.writable) throw denied();
      const [result] = await d.db.batch([
        d.db
          .prepare(
            `UPDATE files_classification_review SET state='closed',updated_at=?
    WHERE org_id=? AND file_id=? AND label_id=? AND version_id=? AND reviewer=? AND state='appeal'`,
          )
          .bind(d.now(), p.orgId, a.id, a.label, a.version, a.by),
        auditStmt(
          d,
          p.orgId,
          actorOf(p),
          "classification.closed",
          a.id,
          { label: a.label, version: a.version },
          { when: "changes()=1", args: [] },
        ),
      ]);
      return { closed: !!result?.meta.changes };
    }
  }
}
