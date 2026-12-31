import { CitationRefs, DRIVE_WRITE_SCOPE, type SourceCommand } from "@admetos/contracts";
import { restricted } from "./access/authority.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Person, Principal } from "./core/identity.js";
import { currentActor } from "./current.js";
import { fileState, copyState } from "./access-state.js";
import { reviewedWhen } from "./move-review.js";
const stale = () => new DriveError("conflict", "Check your sources and their permissions again");
const staleCaptions = `SELECT r.value->>'id' id FROM json_each(?) r
       WHERE EXISTS(SELECT 1 FROM json_each(r.value,'$.tracks') c
        WHERE NOT EXISTS(SELECT 1 FROM files_track t WHERE t.org_id=? AND t.file_id=r.value->>'id'
        AND t.version_id=r.value->>'version' AND t.language=c.value->>'language'
        AND t.revision=c.value->>'revision' AND t.stamp=c.value->>'stamp'))`;
export async function authorizedFiles(d: Drive, p: Person, a: Extract<SourceCommand, { op: "evidence" | "sourceAccess" }>) {
  if (a.actor && (p.orgId !== a.actor.workspace || p.userId !== a.actor.person))
    throw new DriveError("forbidden", "Reopen Files for this account");
  const all = a.files.map((x) => x.id);
  if (new Set(all).size !== all.length) throw new DriveError("invalid", "Select each file only once");
  const start = await visiblePage(d, p, all);
  const selected = a.files.filter((x) => start.get(x.id)?.file?.versionId === x.version);
  const hidden = await restricted(
    d,
    p,
    p.orgId,
    selected.map((x) => x.id),
    ["copy", "download"],
  );
  return selected.filter((x) => !hidden.has(x.id));
}

export async function allowedSources(d: Drive, active: Person, a: Extract<SourceCommand, { op: "sourceAccess" }>) {
  const refs = await authorizedFiles(d, active, a);
  const ids = refs.map((f) => f.id);
  const captions = a.files.filter((r) => r.tracks && ids.includes(r.id));
  if (!captions.length) return ids;
  // No source text crosses the wire. A track can change independently
  // of the object version, even while a comparison is open.
  const { results: stale } = await d.db.prepare(staleCaptions).bind(JSON.stringify(captions), active.orgId).all<{ id: string }>();
  return ids.filter((id) => !stale.some((s) => s.id === id));
}

function request(p: Person, files: CitationRefs) {
  return { op: "sourceAccess" as const, actor: { person: p.userId, workspace: p.orgId }, files };
}

/** A reviewed excerpt save can only narrow an ordinary upload. Never accept
 * a caller-supplied session or treat knowing a version as proof of access. */
export async function beginExcerpts(d: Drive, p: Principal, files: CitationRefs) {
  if (p.kind !== "person" || p.guest || p.consent) throw stale();
  const input = CitationRefs.safeParse(files);
  if (!input.success || (await allowedSources(d, p, request(p, input.data))).length !== input.data.length) throw stale();
  return JSON.stringify({ files: input.data, session: p.filesSession, personal: p.personal });
}

/** Recheck after scanning. Capture D1 state before the final access check so
 * a change at commit can only cancel the save. Reuse the same guards for
 * a single original copied by the embedded destination chooser. */
export async function sourceGuards(d: Drive, p: Person, files: CitationRefs) {
  const out: D1PreparedStatement[] = [];
  const guard = (test: string, ...args: unknown[]) => d.db.prepare(`INSERT INTO files_upload_guard(valid) SELECT (${test})`).bind(...args);
  const visible = await visiblePage(
    d,
    p,
    files.map((r) => r.id),
  );
  for (const ref of files) {
    const item = visible.get(ref.id)?.file;
    if (!item || item.versionId !== ref.version) throw stale();
    const snapshot = await copyState(d, p, item);
    const state = JSON.parse(snapshot.state);
    if (state[0] !== item.versionId || state[3] !== item.folderId || state[8]?.length > 512) throw stale();
    out.push(
      guard(
        `(${fileState})=? AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=?)`,
        d.now(),
        ...snapshot.args,
        snapshot.state,
        item.id,
      ),
    );
    if (snapshot.seal) {
      const step = reviewedWhen(snapshot.seal, d.now());
      out.push(guard(step.when, ...step.args));
    }
  }
  if (files.some((r) => r.tracks)) out.push(guard(`NOT EXISTS(${staleCaptions})`, JSON.stringify(files), p.orgId));
  const active = await currentActor(d, p);
  if (active?.kind !== "person" || (await allowedSources(d, active, request(active, files))).length !== files.length) throw stale();
  return out;
}

export async function publishExcerpts(
  d: Drive,
  u: { by_type: string; by_id: string; org_id: string; by_role: Person["role"] | null; excerpt_refs: string | null },
) {
  if (u.by_type !== "user" || !u.excerpt_refs) throw stale();
  const { files, session, personal } = JSON.parse(u.excerpt_refs);
  const p: Person = {
    kind: "person",
    userId: u.by_id,
    orgId: u.org_id,
    role: u.by_role ?? "member",
    personal,
    scopes: [DRIVE_WRITE_SCOPE],
    ...(session ? { filesSession: session } : {}),
  };
  return sourceGuards(d, p, CitationRefs.parse(files));
}
