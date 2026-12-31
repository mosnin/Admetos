import type { DigestCommand, DigestEntry, DigestSettings, FileDigest, FilesContext } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, type Person } from "./core/identity.js";
import { inbox } from "./inbox.js";
import { queue } from "./approvals.js";
import { budgetWarnings } from "./budgets.js";
import { recordQueue } from "./records.js";

type State = {
  settings: string;
  revision: string;
  window: string | null;
  entries: string;
  acknowledged: string;
  delivery: string | null;
  delivered_at: number | null;
};

const empty: FileDigest = { settings: null, revision: null, unread: 0 };
const conflict = () => new DriveError("conflict", "Your digest changed. Refresh it before continuing.");
const invalid = () => new DriveError("invalid", "Choose an available time zone, different quiet hours and at least one topic.");
const keyOf = (p: Person) => [p.orgId, p.userId];
const load = (d: Drive, p: Person) =>
  d.db
    .prepare("SELECT * FROM files_digest WHERE org_id=? AND user_id=?")
    .bind(...keyOf(p))
    .first<State>();

/** Group by local calendar, not elapsed milliseconds. A repeated wall-clock
 * hour in the fall is a single delivery window. A skipped spring hour rolls
 * into the first real hour after the requested time. */
export function digestWindow(cfg: DigestSettings, now: number) {
  if ((!cfg.shares && !cfg.requests && !cfg.reviews && !cfg.storage) || (cfg.quiet && cfg.quiet.from === cfg.quiet.to)) throw invalid();
  let parts;
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: cfg.zone,
        hourCycle: "h23",
        hour: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      })
        .formatToParts(now)
        .map((x) => [x.type, Number(x.value)]),
    );
  } catch {
    throw invalid();
  }
  const { year, month, day, hour } = parts;
  if (year === undefined || month === undefined || day === undefined || hour === undefined) throw invalid();
  const quiet =
    !!cfg.quiet &&
    (cfg.quiet.from < cfg.quiet.to ? hour >= cfg.quiet.from && hour < cfg.quiet.to : hour >= cfg.quiet.from || hour < cfg.quiet.to);
  const date = Date.UTC(year, month - 1, day) / 86400000;
  const period =
    cfg.frequency === "hourly"
      ? date * 24 + hour
      : cfg.frequency === "daily"
        ? date - Number(hour < cfg.hour)
        : Math.floor((date - Number(hour < cfg.hour) + 3) / 7);
  const initial =
    cfg.frequency === "hourly" ||
    (cfg.frequency === "daily" ? hour >= cfg.hour : new Date(date * 86400000).getUTCDay() === 1 && hour >= cfg.hour);
  return { quiet, window: String(period), initial };
}

/** Only these opaque identifiers are persisted. Recompute titles from the
 * actual queue for each open, including expiry, Trash, departures and blocks. */
export async function digestCandidates(
  d: Drive,
  p: Person,
  ctx: FilesContext,
  cfg: Pick<DigestSettings, "shares" | "requests" | "reviews" | "storage">,
) {
  const box = await inbox(d, p, ctx);
  const entries = new Map<string, DigestEntry>();
  if (cfg.shares) {
    for (const n of box.notices)
      entries.set(n.id, { kind: "share", at: n.at, name: n.target.name, ...(!n.target.folder ? { file: n.target.id } : {}) });
    for (const i of box.incoming) if (i.state === "pending") entries.set(i.id, { kind: "invite", at: i.createdAt });
  }
  if (cfg.requests) {
    for (const r of box.requests) entries.set(r.id, { kind: "request", at: r.at, name: r.target.name });
    for (const r of box.decisions) entries.set(r.id + "-decision", { kind: "decision", at: r.at });
  }
  if (cfg.storage && p.role !== "member") {
    for (const a of await budgetWarnings(d, p)) {
      const what = a.area.startsWith("team:") ? "Team library" : a.area.startsWith("app:") ? "App attachments" : "Shared workspace files";
      entries.set(["budget", a.area, a.revision, a.status].join("/"), {
        kind: "budget",
        at: new Date(d.now()).toISOString(),
        name: what + (a.status === "full" ? " · Storage full" : " · Near storage limit"),
      });
    }
  }
  if (cfg.reviews) {
    for (const c of box.conversations)
      if (c.unread > 0) entries.set([c.invitation, c.file, c.at].join("/"), { kind: "review", at: c.at, name: c.name });
    const records = await recordQueue(d, p, { op: "recordQueue", view: "mine" });
    for (const r of records.items) if (r.mine) entries.set(r.id, { kind: r.kind, at: r.created, due: r.due, name: r.name, file: r.file });
    if (!p.personal) {
      const due = await queue(d, p, { op: "approvalQueue", view: "mine" });
      for (const { file, name, review } of due.items) {
        if (review.mayVote) entries.set(review.id, { kind: "approval", file, name, at: review.created, due: review.due });
      }
    }
  }
  return new Map([...entries].sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at) || a[0].localeCompare(b[0])));
}
async function preferences(d: Drive, p: Person, a: Extract<DigestCommand, { op: "digestSettings" }>) {
  const rev = crypto.randomUUID(),
    bind = keyOf(p);
  if (!a.settings) {
    if (!a.revision) throw conflict();
    const result = await d.db
      .prepare("DELETE FROM files_digest WHERE org_id=? AND user_id=? AND revision=?")
      .bind(...bind, a.revision)
      .run();
    if (!result.meta.changes) throw conflict();
    return;
  }
  const { window, initial } = digestWindow(a.settings, d.now());
  const row = JSON.stringify(a.settings);
  const save = a.revision
    ? d.db
        .prepare(
          `UPDATE files_digest SET settings=?,revision=?,window=?,entries='[]',delivery=NULL,delivered_at=NULL
     WHERE org_id=? AND user_id=? AND revision=?`,
        )
        .bind(row, rev, initial ? null : window, ...bind, a.revision)
    : d.db
        .prepare("INSERT OR IGNORE INTO files_digest(settings,revision,window,org_id,user_id) VALUES(?,?,?,?,?)")
        .bind(row, rev, initial ? null : window, ...bind);
  if (!(await save.run()).meta.changes) throw conflict();
}

export async function handleDigest(d: Drive, p: Person, input: DigestCommand, ctx: FilesContext): Promise<FileDigest> {
  if (p.guest || !canRead(p)) throw new DriveError("forbidden", "A signed-in Files account is required");
  if (input.op === "digestSettings") await preferences(d, p, input);
  if (input.op === "digestRead") {
    const result = await d.db
      .prepare(
        `UPDATE files_digest SET acknowledged=(SELECT json_group_array(value) FROM
  (SELECT value FROM json_each(acknowledged) UNION SELECT value FROM json_each(entries))),
  entries='[]',delivery=NULL,delivered_at=NULL,revision=? WHERE org_id=? AND user_id=? AND delivery=?`,
      )
      .bind(crypto.randomUUID(), ...keyOf(p), input.delivery)
      .run();
    if (!result.meta.changes) throw conflict();
  }
  const open = input.op !== "digest" || !!input.open;
  for (let i = 0; i < 3; i++) {
    const state = await load(d, p);
    if (!state) return empty;
    const cfg = JSON.parse(state.settings) as DigestSettings;
    const now = d.now(),
      { window, quiet } = digestWindow(cfg, now);
    const prior = JSON.parse(state.entries) as string[];
    const due = !quiet && (state.window === null || Number(state.window) < Number(window));
    const old = JSON.parse(state.acknowledged) as string[];
    const current = due || (open && prior.length > 0) ? await digestCandidates(d, p, ctx, cfg) : null;
    const seen = new Set(old);
    const ids = current ? [...current.keys()].filter((k) => (due ? !seen.has(k) : prior.includes(k))) : prior;
    const firstDelivery = due && ids.some((id) => !prior.includes(id));
    const delivery = ids.length ? (firstDelivery ? crypto.randomUUID() : state.delivery) : null;
    const at = ids.length ? (firstDelivery ? now : state.delivered_at) : null;
    let revision = state.revision;
    if (due || ids.length !== prior.length) {
      revision = crypto.randomUUID();
      // Another tab may be acknowledging this very batch or switching it off.
      // A losing check recomputes under the winner's settings and read cursor.
      const saved = await d.db
        .prepare(
          `UPDATE files_digest SET window=?,entries=?,acknowledged=?,delivery=?,delivered_at=?,revision=?
    WHERE org_id=? AND user_id=? AND revision=?`,
        )
        .bind(
          due ? window : state.window,
          JSON.stringify(ids),
          JSON.stringify(due ? old.filter((k) => current!.has(k)) : old),
          delivery,
          at,
          revision,
          ...keyOf(p),
          state.revision,
        )
        .run();
      if (!saved.meta.changes) continue;
    }
    return {
      settings: cfg,
      revision,
      unread: ids.length,
      quiet,
      ...(delivery && at !== null ? { delivery, deliveredAt: new Date(at).toISOString() } : {}),
      ...(open ? { entries: current ? ids.flatMap((id) => (current.has(id) ? [current.get(id)!] : [])) : [] } : {}),
    };
  }
  throw conflict();
}
