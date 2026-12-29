import {DeliveryControls} from "./delivery";
import { useEffect, useMemo, useRef, useState,lazy,Suspense } from "react";
import {ConnectedApps} from "./picker";
import {InviteAccounts} from "./inbox";
import { Destinations } from "./destinations";
import { usePages } from "./paging";
import { useShell } from "../../shell";
import { fileAnchor } from "@admetos/collab/files";
import type { Subject } from "../../client/collab";
import { ClientError } from "../../client/port";
import type {
  DriveActivityRow,
  DriveCopyPlan,
  DriveFileDetail,
  DriveGranteeInput,
  DriveItem,
  DriveShareView,
  DriveSpaceChoice,
  Member,
  Team,
} from "../../client/types";
import { BrandLogo } from "../../components/brand-logo";
import { Bot, Copy, Folder, Person, Upload, type Icon } from "../../components/icons";
import { FilterMenu } from "../../components/data";
import { Load } from "../../components/load";
import { Avatar, Button, cx, ERROR_COPY, inputCls, Modal, Segmented } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { AccessLine, baseAudience, Grant } from "./access";
import { ExpiryField,useExpiry } from "./expiry-field";
import { PersonPicker } from "./people";
import { appName, stamp } from "../../lib/format";
import { EmptyNote } from "../../components/page";
import { Sheet } from "../../components/sheet";
import type { DriveAt } from "../../client/port";
import { isValidName } from "./formats";

export const authorOf = (d: DriveItem) =>
  d.by.name ?? (d.by.kind === "agent" ? "An agent" : d.by.kind === "app" ? appName(d.app) : d.by.kind === "link" ? "Upload link" : "A teammate");
/** A folder as one zip (ADR 0053 decision 21): a navigation, as a file's download is. */
export const zipUrl = (id: string) => `/api/drive/folders/${encodeURIComponent(id)}/zip`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A name a new folder can take here: "Untitled folder", or the first numbered one no item here has. */
export function freshFolderName(items: { name: string }[]): string {
  const taken = new Set(items.map((d) => d.name.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? "Untitled folder" : `Untitled folder ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
export const validName = isValidName;
const RECENT_MAX = 8;
/** Folders in the order "Move to" offers them: the ones moved into most recently first, then the rest as listed. */
export function recentFirst<T extends { id: string }>(folders: T[], recent: string[]): T[] {
  const rank = new Map(recent.map((id, i) => [id, i]));
  return [...folders].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}
/** The recent list with `id` moved to the front. */
export const withRecent = (recent: string[], id: string): string[] => [id, ...recent.filter((x) => x !== id)].slice(0, RECENT_MAX);
/** People whose name matches what was typed: names starting with it first, then any word starting with it, then any containing it. */
export function matchPeople<T extends { label: string }>(people: T[], q: string): T[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  const rank = (p: T) => {
    const n = p.label.toLowerCase();
    return n.startsWith(t) ? 0 : n.split(/\s+/).some((w) => w.startsWith(t)) ? 1 : n.includes(t) ? 2 : 3;
  };
  return people
    .map((p) => [p, rank(p)] as const)
    .filter(([, r]) => r < 3)
    .sort((a, b) => a[1] - b[1])
    .map(([p]) => p);
}
/** The row of a folder being named before it is made. */
export const NEW_FOLDER = "new-folder";
/** Put focus back on a row's name, once it is drawn (a new folder's row arrives with the next listing). */
export function focusRow(id: string, frames = 60, from?: "resume" | "inspect"): void {
  requestAnimationFrame(() => {
    const escaped = CSS.escape(id);
    const origin = from && document.querySelector<HTMLElement>(`[data-${from}="${escaped}"]`);
    const el = origin ?? document.querySelector<HTMLElement>(`[data-item="${escaped}"],[data-current-folder="${escaped}"] .files-folder-actions`);
    if (el) el.focus();
    else if (frames > 0) focusRow(id, frames - 1, from);
  });
}
export const failed = (e: unknown, what: string) =>
  e instanceof ClientError && e.code !== "unavailable" ? ERROR_COPY[e.code] : `${what} did not work. Try again.`;
/**
 * Finishes one in-place edit: saves it, then closes it and focuses the row it named. `session` counts edits begun,
 * read when this one finishes; if another edit began while the save was out (a rename blurred by New folder), that
 * edit is left open and keeps focus. Resolves false when Drive refused it, so the edit can stay open.
 */
export async function finishEdit(
  session: { current: number },
  save: () => Promise<string | false>,
  done: { close: () => void; focus: (id: string) => void },
): Promise<boolean> {
  const mine = session.current;
  const focus = await save();
  if (focus === false) return false;
  if (session.current !== mine) return true;
  done.close();
  done.focus(focus);
  return true;
}

/** The cache key of one listing, so the page, the move picker and tests agree on it. */
export function driveKey(at: DriveAt): string {
  if (at.browse || at.highlights || at.collection) return JSON.stringify(["browse", at]);
  if (at.view) return JSON.stringify(["files", at.view, at.query ?? "", at.cursor ?? "", !!at.trash]);
  const mine = at.space && at.space !== "workspace" ? `:${at.space}` : "";
  return at.trash ? `drive:trash${mine}` : at.folder ? `drive:${at.folder}` : `drive${mine}`;
}

/** The space a page address names: the workspace's unless a team workspace names the viewer's own or a team's. */
export function spaceFrom(raw: string | null, personal: boolean): DriveSpaceChoice {
  if (personal || !raw) return "workspace";
  return raw === "private" || /^team:[A-Za-z0-9_]{1,64}$/.test(raw) ? (raw as DriveSpaceChoice) : "workspace";
}

/** The spaces the switcher offers: the workspace's, the viewer's own, then each team they are in, by name. */
export function spaceOptions(
  people: { members: Member[]; teams: Team[] } | null,
  viewerId: string | undefined,
): { value: DriveSpaceChoice; label: string }[] {
  const mine = new Set(people?.members.find((m) => m.id === viewerId)?.teams ?? []);
  const teams = (people?.teams ?? []).filter((t) => mine.has(t.id)).sort((a, b) => a.name.localeCompare(b.name));
  return [
    { value: "workspace", label: "Workspace" },
    { value: "private", label: "Only me" },
    ...teams.map((t) => ({ value: `team:${t.id}` as const, label: t.name })),
  ];
}

/** An item's own history, folded until asked for: it loads only then. */
export function History({ target }: { target: string }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <Activity target={target} />
  ) : (
    // Text-aligned with the section headings: no inset of its own, the hover wash reaching out past the text.
    <Button size="sm" variant="ghost" className="-ml-2.5 self-start" onClick={() => setOpen(true)}>
      Show history
    </Button>
  );
}

// Each action in plain words, given what it was done to ("Reports", or "this folder" on the item's own history).
// An action with no phrase here is not shown at all, so an internal name never reaches the page.
const ACTION_WORD: Record<string, (it: string | null) => string> = {
  "library.transferred": it => "moved " + (it || "this item") + " into a team library",
  "file.described": it=>it?"updated the description of "+it:"updated the description",
  "file.labeled":it=>it?"changed labels on "+it:"changed a label",
  "file.created": (it) => (it ? `added ${it}` : "added it"),
  "file.versioned": (it) => (it ? `added a version of ${it}` : "added a version"),
  "file.copied": (it) => (it ? `made ${it} as a copy` : "made it as a copy"),
  "file.renamed": (it) => (it ? `renamed ${it}` : "renamed it"),
  "file.moved": (it) => (it ? `moved ${it}` : "moved it"),
  "file.trashed": (it) => (it ? `moved ${it} to the trash` : "moved it to the trash"),
  "file.restored": (it) => (it ? `restored ${it}` : "restored it"),
  "file.deleted": (it) => (it ? `deleted ${it} forever` : "deleted it forever"),
  "file.version_restored": (it) => (it ? `restored an earlier version of ${it}` : "restored an earlier version"),
  "file.shared": (it) => (it ? `shared ${it}` : "shared it"),
  "file.unshared": (it) => (it ? `removed access to ${it}` : "removed access"),
  "folder.moved": (it) => (it ? `moved ${it}` : "moved it"),
  "folder.renamed": (it) => (it ? `renamed ${it}` : "renamed it"),
  "folder.created": (it) => (it ? `made ${it}` : "made it"),
  "folder.copied": (it) => (it ? `made ${it} as a copy` : "made it as a copy"),
  "folder.trashed": (it) => (it ? `moved ${it} to the trash` : "moved it to the trash"),
  "folder.restored": (it) => (it ? `restored ${it}` : "restored it"),
  "folder.deleted": (it) => (it ? `deleted ${it} forever` : "deleted it forever"),
  "folder.shared": (it) => (it ? `shared ${it}` : "shared it"),
  "folder.unshared": (it) => (it ? `removed access to ${it}` : "removed access"),
  "folder.remembered": (it) => `let agents use ${it ?? "this folder"}`,
  "folder.forgotten": (it) => `stopped agents using ${it ?? "this folder"}`,
  "edit_links.set": () => "changed whether links allow editing",
  "quota.set": () => "changed the storage limit",
  "capacity.requested": () => "requested more storage",
  "capacity.withdrawn": () => "withdrew a storage request",
  "capacity.declined": () => "declined a storage request",
};
const BY_WORD: Record<Exclude<DriveActivityRow["by"]["kind"], "system">, string> = {
  user: "Someone",
  agent: "An agent",
  app: "An app",
  link: "Someone with a link",
};

const NAME = "\u0001";

/** One row of activity as who did it, the words around the item's name, and the name, so a long name or actor can be cut and the verb never is; null for an action that has no words. */
export function activityParts(a: DriveActivityRow, withTarget: boolean): { who: string; before: string; name: string; after: string } | null {
  const phrase = ACTION_WORD[a.action];
  if (!phrase) return null;
  const name = withTarget ? a.targetName : null;
  let what = phrase(name ? NAME : null);
  // Drive's own work (the trash emptying itself) names no one.
  const who = a.by.kind === "system" ? "" : (a.by.name ?? BY_WORD[a.by.kind]);
  if (!who) what = what.charAt(0).toUpperCase() + what.slice(1);
  const [before, after = ""] = what.split(NAME);
  return { who, before: before!, name: name && what.includes(NAME) ? name : "", after };
}

/** One row of activity in words, or null for an action that has none (and is then not shown). */
export function activityLine(a: DriveActivityRow, withTarget: boolean): string | null {
  const p = activityParts(a, withTarget);
  return p ? (p.who ? `${p.who} ` : "") + p.before + p.name + p.after : null;
}

/** What happened (ADR 0053 decision 23): a file's or folder's own rows, or the workspace's for an owner or admin. */
function Activity({ target }: { target: string | null }) {
  const client = useClient();
  const r = useResource(`drive:activity:${target ?? "all"}`, (c) => c.driveActivity(target));
  const [more, setMore] = useState<{ items: DriveActivityRow[]; cursor: string | null } | null>(null);
  if (r.status === "error" && r.error.code === "forbidden") return <EmptyNote>Only owners and admins see the workspace's activity.</EmptyNote>;
  return (
    <div>
      {target ? <h3 className="t-meta mb-1.5 text-faint">Activity</h3> : null}
      <Load r={r} rows={3}>
        {(page) => {
          const items = [...page.items, ...(more?.items ?? [])].flatMap((a) => {
            const line = activityParts(a, target === null);
            return line ? [{ ...a, line }] : [];
          });
          const cursor = more ? more.cursor : page.cursor;
          return items.length ? (
            <>
              <ul className="divide-y divide-border">
                {items.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-2 text-[0.8125rem]">
                    {/* Only the names give way; the words between them never do. Spaces are kept as gaps, since a cut span drops its edge spaces. */}
                    <span className="flex min-w-0 flex-1 gap-[0.3em] overflow-hidden">
                      {a.line.who ? <span className="min-w-0 max-w-[45%] shrink-0 truncate">{a.line.who}</span> : null}
                      {a.line.before.trim() ? <span className="shrink-0 whitespace-nowrap">{a.line.before.trim()}</span> : null}
                      {a.line.name ? <span className="min-w-0 truncate">{a.line.name}</span> : null}
                      {a.line.after.trim() ? <span className="shrink-0 whitespace-nowrap">{a.line.after.trim()}</span> : null}
                    </span>
                    <span className="t-meta tabular shrink-0 text-faint">{stamp(a.at)}</span>
                  </li>
                ))}
              </ul>
              {cursor ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void client
                      .driveActivity(target, cursor)
                      .then((p) => setMore({ items: [...(more?.items ?? []), ...p.items], cursor: p.cursor }))
                  }
                >
                  Older
                </Button>
              ) : null}
            </>
          ) : (
            <EmptyNote>Nothing yet.</EmptyNote>
          );
        }}
      </Load>
    </div>
  );
}

/** The workspace's activity (ADR 0053 decision 23), for an owner or admin. */
export function ActivitySheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} title="Activity" footer={<Button onClick={onClose}>Done</Button>}>
      <div className="px-5 py-4">
        <Activity target={null} />
      </div>
    </Sheet>
  );
}

/** A file's discussion: new threads attach to the version on screen, so they stay with it when a new one comes. */
export function fileSubject(f: DriveFileDetail): Subject {
  const current = f.versions.find((v) => v.current);
  let anchor: string | undefined;
  try {
    anchor = current ? fileAnchor(current.id) : undefined;
  } catch {
    // Not a Drive version id (a preview's sample file): the thread is on the file as a whole.
  }
  return { kind: "file", id: f.item.id, title: f.item.name, ...(anchor ? { anchor } : {}) };
}

/**
 * Who a share is with, in words: the name Drive gave, else the one the workspace's members and agents list has
 * for that id, else a plain word. An id is never shown.
 */
export function shareLabel(s: DriveShareView, names?: ReadonlyMap<string, string>): string {
  if (s.kind === "link") return s.role === "upload" ? "Upload link" : "Anyone with the link";
  if (s.kind === "team") return s.ref && names?.get(s.ref) ? `${names.get(s.ref)} team` : "Workspace team";
  if (s.kind === "workspace") return s.name ? `Everyone in ${s.name}` : "Another workspace";
  return s.name ?? (s.ref ? names?.get(s.ref) : undefined) ?? (s.kind === "agent" ? "An agent" : "Someone");
}

/** The workspace's people and agents by id, as the share sheet's pickers list them, to name who a share is with. */
function useShareNames(): ReadonlyMap<string, string> {
  const members = useResource("members", (c) => c.members());
  const agents = useResource("agents", (c) => c.agents());
  const people = members.status === "ready" ? members.data.members : null;
  const bots = agents.status === "ready" ? agents.data : null;
  return useMemo(
    () => new Map([...(members.data?.teams ?? []).map(t=>[t.id,t.name] as const),...(people ?? []).map((m) => [m.id, m.name] as const), ...(bots ?? []).map((a) => [a.id, a.name] as const)]),
    [people, bots, members.data?.teams],
  );
}

export function Shares({id,shares,onRemove,reload}:{id:string;shares:DriveShareView[];onRemove?:(s:DriveShareView)=>void;reload?:()=>void}) {
  const names=useShareNames();
  const revision=shares.map(s=>s.id+s.role+s.expiresAt).join("/");
  return <ul className="divide-y divide-border">{shares.map(s=>
    <Grant id={id} key={s.id+s.role+s.expiresAt} revision={revision} name={shareLabel(s,names)} grant={s} onRemove={onRemove} reload={reload}/>
  )}</ul>;
}

/**
 * A name edited where it is shown: the stem selected (everything for a folder) so typing replaces it and the
 * extension stays. Enter or leaving the field saves, Escape keeps the old name. A refused save keeps it open.
 */
export function NameEdit({ d, icon: I, onDone }: { d: DriveItem; icon: Icon; onDone: (name: string | null) => Promise<boolean> }) {
  const [name, setName] = useState(d.name);
  const input = useRef<HTMLInputElement>(null);
  // Busy while a save is out; done once one landed, so the blur that follows Enter or unmounting saves nothing twice.
  const busy = useRef(false);
  const done = useRef(false);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = d.kind === "folder" ? -1 : d.name.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : d.name.length);
  }, [d.kind, d.name]);
  const valid = validName(name);
  const finish = async (save: boolean) => {
    if (busy.current || done.current) return;
    busy.current = true;
    const ok = await onDone(save && valid ? name.trim() : null);
    busy.current = false;
    done.current = ok;
    if (!ok) input.current?.focus();
  };
  return (
    <span className="cell-link w-full">
      <span className="file-tile rounded-lg" data-kind={d.kind}>
        <I size={16} />
      </span>
      <input
        className={cx(inputCls, "min-w-0 flex-1")}
        ref={input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={255}
        aria-label="Name"
        aria-invalid={!valid || undefined}
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (valid) void finish(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            void finish(false);
          }
        }}
        onBlur={() => void finish(true)}
      />
    </span>
  );
}

/** Where the move picker opens: where the file itself lives (a search result may be in either space), else the page's place. */
export function moveFrom(
  item: DriveItem,
  page: { space: DriveSpaceChoice; folder: string | null },
): { space: DriveSpaceChoice; start: string | null } {
  return { space: item.space ?? page.space, start: item.folder !== undefined ? item.folder : page.folder };
}

/** Where a file goes: walk the folders of its space and move it to the one shown. */
export function MoveSheet({
  item,
  verb = "Move",
  space: origin,
  start,
  onClose,
  onMove,
  onTeam,
  exclude,
  onFolder,
}: {
  item: DriveItem;
  exclude?: string[];
  verb?: "Move" | "Copy" | "Add shortcut";
  space: DriveSpaceChoice;
  start: string | null;
  onClose: () => void;
  onMove: (to: string | null, toName: string, space: DriveSpaceChoice) => Promise<boolean>;
  onTeam?: () => void;
  onFolder?: () => void;
}) {
  const { viewer } = useShell();
  const client = useClient();
  const personal = viewer?.workspace.personal ?? true;
  const copying = verb !== "Move";
  // A shared item may have a parent the recipient cannot even see. Start
  // its copy in the recipient's personal space, away from the workspace.
  const ownCopy = copying && (item.readOnly || !item.space || item.app !== "drive");
  const [space, setSpace] = useState<DriveSpaceChoice>(ownCopy ? (personal ? "workspace" : "private") : origin);
  const [at, setAt] = useState<string | null>(ownCopy ? null : start);
  const wantsSpaces = !personal && copying;
  const members = useResource(wantsSpaces ? "members" : "members:none", (c) =>
    wantsSpaces ? c.members() : Promise.resolve({ members: [], teams: [] }),
  );
  const choices = spaceOptions(members.data ?? null, viewer?.person.id);
  if (!choices.some((c) => c.value === space)) choices.push({ value: space, label: "Team" });
  const rootName = personal ? "My files" : (choices.find((c) => c.value === space)?.label ?? "My files");
  const [folderName, setFolderName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState("");
  const newFolder = async () => {
    if (!folderName || !isValidName(folderName) || saving) return;
    setSaving(true);
    setCreateError("");
    try {
      const created = await client.driveNewFolder({
        name: folderName.trim(),
        parent: at,
        ...(at ? {} : { space }),
        ...(viewer ? { actor: { workspace: viewer.workspace.id, person: viewer.person.id } } : {}),
      });
      r.reload();
      setFolderName(undefined);
      setAt(created.id);
      onFolder?.();
    } catch (err) {
      setCreateError(err instanceof ClientError ? ERROR_COPY[err.code] : "Couldn’t create the folder. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const where = at ? { folder: at } : space !== "workspace" ? { space } : {};
  const { resource: r, more, loading, error } = usePages("move:" + driveKey(where), where);
  // Copying a folder: how much it holds, counted by planning the copy. That stores a plan, which changes no file
  // and is swept when it expires; nothing is made until the copy.
  const counted = useResource(verb === "Copy" && item.kind === "folder" ? `drive:copy-count:${item.id}:${space}` : "drive:copy-count:none", (c) =>
    verb === "Copy" && item.kind === "folder"
      ? c.drivePlanCopy(item.id, { space, folder: space === origin && !ownCopy ? start : null })
      : Promise.resolve(null),
  );
  const plan: DriveCopyPlan | null = counted.status === "ready" ? counted.data : null;
  const v = r.status === "ready" ? r.data : null;
  const up = v?.path.at(-1)?.id ?? null;
  const excluded=!!at&&(exclude?.includes(at)||v?.path.some(f=>exclude?.includes(f.id)));
  const valid=!!v&&v.writable!==false&&!excluded&&(v.folder?.id??null)===at;
  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={`${verb} ${item.name}`}
      footer={
        <>
          <Button disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              saving ||
              folderName !== undefined ||
              !valid ||
              !v ||
              v.writable === false ||
              (v.folder?.id ?? null) !== at ||
              (verb === "Move" && at === start && !item.id.startsWith("bulk:")) ||
              (verb === "Copy" && item.kind === "folder" && !plan)
            }
            onClick={() => {
              onClose();
              void onMove(at, v?.folder?.name ?? rootName, space);
            }}
          >
            {plan ? `Copy ${plural(plan.count, "item")} here` : `${verb} here`}
          </Button>
        </>
      }
    >
      <div>
        {onTeam && <button className="files-link mb-3" disabled={saving} onClick={onTeam}>Move to team library…</button>}
        {wantsSpaces && (
          <label className="block text-[13px] mb-3">
            {verb==="Add shortcut"?"Shortcut location":"Copy to"}
            <select
              className={inputCls + " mt-1"}
              value={space}
              disabled={saving}
              onChange={(e) => {
                setSpace(e.target.value as DriveSpaceChoice);
                setAt(null);
                setFolderName(undefined);
                setCreateError("");
              }}
            >
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {verb==="Add shortcut"&&<p className="t-meta mb-3">Shortcuts are only visible to you. They never grant access.</p>}
        {wantsSpaces && verb==="Copy"&&space !== "private" && (
          <p className="t-meta mb-3 text-muted-foreground">
            {space === "workspace" ? "Everyone in the workspace can see this copy." : "Members of this team can see the copy."}
          </p>
        )}
        <Destinations origin={origin} across={copying} exclude={exclude??[]} disabled={saving} select={d=>{setSpace(d.space??origin);setAt(d.id);setFolderName(undefined);setCreateError("")}}/>
        {excluded&&<p role="alert" className="text-destructive mb-2">Choose a folder outside the selected items.</p>}
        {verb!=="Add shortcut"&&at&&<p className="t-meta mb-2 text-muted-foreground">Anyone with access to the destination folder may see these items.</p>}
        {v?.path.length?<nav className="files-move-path" aria-label="Destination path">
          <button type="button" disabled={saving} onClick={()=>setAt(null)}>{rootName}</button>
          {v.path.map(f=><button type="button" key={f.id} disabled={saving} onClick={()=>setAt(f.id)}> / {f.name}</button>)}
        </nav>:null}
        {counted.status === "error" && (
          <p className="text-destructive" role="alert">
            Couldn’t count this folder. Check your access and its size.
          </p>
        )}
        {plan?.left ? (
          <p className="t-meta mb-3 text-muted-foreground">
            {plan.left} {plan.left === 1 ? "file" : "files"} still being checked won&apos;t be copied.
          </p>
        ) : null}
        <div className="mb-2 flex items-center gap-2">
          {at ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setFolderName(undefined);
                setCreateError("");
                setAt(up);
              }}
            >
              ‹ Back
            </Button>
          ) : null}
          <span className="t-meta truncate text-faint">{v?.folder?.name ?? rootName}</span>
          {valid && folderName === undefined && (
            <Button
              size="sm"
              className="ml-auto shrink-0"
              onClick={() => {
                setFolderName("");
                setCreateError("");
              }}
            >
              New folder
            </Button>
          )}
        </div>
        {folderName !== undefined && (
          <form
            className="mb-2 flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void newFolder();
            }}
          >
            <input
              autoFocus
              aria-label="New folder name"
              maxLength={255}
              className={inputCls + " min-w-0"}
              value={folderName}
              placeholder="Folder name"
              disabled={saving}
              onChange={(e) => setFolderName(e.target.value)}
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setFolderName(undefined);
                setCreateError("");
              }}
            >
              Cancel
            </Button>
            <Button size="sm" type="submit" disabled={!isValidName(folderName)} loading={saving}>
              Create
            </Button>
          </form>
        )}
        {createError && (
          <p role="alert" className="text-destructive">
            {createError}
          </p>
        )}
        <Load r={r} rows={4}>
          {(list) => {
            const folders = list.items.filter((d) => d.kind === "folder" && d.id !== item.id && !exclude?.includes(d.id) && !d.readOnly);
            return folders.length ? (
              <ul className="divide-y divide-border">
                {folders.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className="cell-link w-full py-2 text-left"
                      disabled={saving}
                      onClick={() => {
                        setFolderName(undefined);
                        setCreateError("");
                        setAt(f.id);
                      }}
                    >
                      <span className="file-tile rounded-lg" data-kind="folder">
                        <Folder size={16} />
                      </span>
                      <span className="cell-t">{f.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyNote>No folders in here.</EmptyNote>
            );
          }}
        </Load>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        {v?.cursor && v.items.filter((d) => d.kind === "folder").length >= 100 && (
          <Button loading={loading} size="sm" onClick={() => void more()}>
            Load more folders
          </Button>
        )}
      </div>
    </Modal>
  );
}

const Attendees=lazy(()=>import("./attendees"));
const SharePeople = lazy(() => import("./share-people"));
type ShareTo = "team" | "person" | "agent" | "workspace" | "link" | "request";
const DAYS = ["1", "7", "30", "90"] as const;
/** A file request ends within 30 days. */
const UploadLinks=lazy(()=>import("./upload-links").then(m=>({default:m.UploadLinks})));
const REQUEST_DAYS = ["1", "7", "30"] as const;

/**
 * Share one file or folder: with a person, an agent, everyone in the workspace, or anyone holding a link. A
 * folder can grant read-only access or collect uploads privately with a separate file request.
 */
/** Who answers whether the workspace's links may edit: its owners and admins, as Drive's `setEditLinks` asks, a personal workspace's owner included. */
export function mayAllowEditLinks(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

// Turning edit links off ends every edit link in the workspace, and turning them back on brings none back, so it is said before it is done.
export function EndEditLinksSheet({
  workspace,
  count,
  onDone,
  onClose,
}: {
  workspace: string;
  count: number;
  onDone: () => void;
  onClose: () => void;
}) {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.driveSetEditLinks(false);
      onDone();
      onClose();
    } catch (e) {
      setError(failed(e, "Turning off edit links"));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Turn off edit links for ${workspace}?`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void end()}>
            Turn off
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[0.8125rem]">
        <p>{count === 0 ? "No edit links are open." : `Ends ${count} edit ${count === 1 ? "link" : "links"}.`}</p>
        {error ? <p className="text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}

export function ShareSheet({
  item,
  recipient,
  solo,
  workspace,
  editLinks,
  manager,
  onEditLinks,
  onChange,
  onClose,
}: {
  item: DriveItem;
  recipient?: { kind:"person" | "agent"; id:string };
  solo: boolean;
  workspace: string;
  editLinks: boolean;
  manager: boolean;
  onEditLinks: () => void;
  onChange: () => void;
  onClose: () => void;
}) {
  const client = useClient();
  const visitPolicy=useResource("files:policy",c=>c.files({op:"policy"}));
  const [external,outside]=useState(false);
  const [meeting,attend]=useState(false);
  const [many,selectMany]=useState(false);
  const [notify,setNotify]=useState(false),[message,setMessage]=useState(""),expiry=useExpiry();
  const rules=useResource("files:sharing:"+item.id,c=>c.files({op:"sharing",id:item.id}));
  const limited=!!item.limited || rules.data?.limited;
  const readOnly=rules.data?.canShare===false;
  const audience=rules.data?.audience??[];
  const pauseGrants=audience.includes("share");
  const teamInternal=item.space?.startsWith("team:")&&!manager;
  const pauseInvites=pauseGrants||audience.includes("external")||!!teamInternal;
  const changeRules=async(editorsCanShare:boolean)=>{
    setBusy(true);setError(null);
    try{ rules.set(await client.files({op:"sharing",id:item.id,editorsCanShare}));onChange(); }
    catch(e){setError(failed(e,"Updating sharing settings"))}finally{setBusy(false)}
  };
  const isFile = item.kind !== "folder";
  const detail = useResource(isFile ? `drive:file-shares:${item.id}` : `drive:folder-shares:${item.id}`, (c) =>
    isFile ? c.driveFile(item.id).then((d) => d.shares) : c.driveFolderShares(item.id),
  );
  const members = useResource("members", (c) => c.members());
  const agents = useResource("agents", (c) => c.agents());
  const [to, setTo] = useState<ShareTo>(recipient?.kind ?? (solo ? (item.app === "drive" || isFile ? "link" : "agent") : "person"));
  const [who, setWho] = useState(recipient?.id ?? "");
  const [role, setRole] = useState<"viewer" | "commenter" | "editor">("viewer");
  const [find, setFind] = useState("");

  const [days, setDays] = useState<(typeof DAYS)[number]>("7");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ id: string; url: string; copied?: boolean } | null>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const copyLink = async () => {
    if (!issued) return;
    linkField.current?.select();
    setError(null);
    try {
      await navigator.clipboard.writeText(issued.url);
      setIssued((value) => (value?.id === issued.id ? { ...value, copied: true } : value));
    } catch {
      setError("Select and copy the link above. This browser couldn’t copy it automatically.");
    }
  };
  // Set at once when an owner or admin allows edit links here, before the usage reload lands.
  const [allow, setAllow] = useState(editLinks);
  useEffect(() => setAllow(editLinks), [editLinks]);
  const [added, setAdded] = useState<DriveShareView[]>([]);
  // An invited person has no account yet, so nothing can be shared with them until they join.
  const people = members.status === "ready" ? members.data.members.filter((m) => !m.invited).map((m) => ({ value: m.id, label: m.name })) : null;
  const bots = agents.status === "ready" ? agents.data.map((a) => ({ value: a.id, label: a.name })) : null;
  const groups = (members.data?.teams ?? []).map(t=>({value:t.id,label:`${t.name} (${t.members})`}));
  const choices = to === "team" ? groups : to === "person" ? people : to === "agent" ? bots : null;
  // While the list of people loads, the field is already there to type into; only a list that failed asks for an id.
  const finding = to === "person" && members.status !== "error" && (people === null || people.length > 0);
  const picked = people?.find((p) => p.value === who)?.label ?? null;
  const [note, setNote] = useState("");
  const [history, reviewLinks] = useState(false);
  const [filesCap, setFilesCap] = useState("100");
  const [sizeCap, setSizeCap] = useState("1024");
  const invalidCaps = to === "request" && (!/^\d+$/.test(filesCap) || Number(filesCap) < 1 || Number(filesCap) > 1000 ||
    !/^\d+$/.test(sizeCap) || Number(sizeCap) < 1 || Number(sizeCap) > 10240);
  const grantee: DriveGranteeInput | null =
    to === "request"
      ? null
      : to === "workspace"
        ? { kind: "workspace" }
        : to === "link"
          ? { kind: "link", days: Number(days) }
          : who.trim()
            ? { kind: to, id: who.trim() }
            : null;
  // A link that would edit, in a workspace whose links may not: the workspace has to allow it first.
  const blocked = to === "link" && role === "editor" && !allow;
  const prevented = pauseGrants || (to==="agent"&&audience.includes("apps")) || ((to==="link"||to==="request")&&pauseInvites) || (to==="link"&&audience.includes("download"));
  const existing = (to==="person"||to==="agent"||to==="team")&&!!who&&detail.data?.some(x=>x.kind===to&&x.ref===who);
  const verified = !recipient || !who || (to !== "person" && to !== "agent") || choices?.some((choice) => choice.value === who);
  const ready = verified && !invalidCaps && !expiry.error && !existing && !readOnly && !rules.error && !prevented && !blocked && !issued && (to === "request" || grantee !== null);
  const known = detail.status === "ready" ? detail.data : [];
  const shares = [...known, ...added.filter((x) => !known.some((k) => k.id === x.id))];
  const share = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = grantee
        ? await client.driveShare(item.id, grantee, role,{...(grantee.kind==="person"&&notify?{message}:{}),...(["person","agent","team"].includes(grantee.kind)&&expiry.value?{expiresAt:expiry.value}:{})})
        : await client.driveRequestFiles(item.id, { days: Number(days), maxFiles:Number(filesCap),maxBytes:Number(sizeCap)*1024**2, ...(note.trim() ? { note: note.trim() } : {}) });
      setAdded((a) => [...a, r.share]);
      detail.reload();
      setIssued(r.linkUrl ? { id: r.share.id, url: r.linkUrl } : null);
      setWho("");
      setFind("");
      setNote("");setMessage("");setNotify(false);expiry.reset();
      onChange();
    } catch (e) {
      setError(failed(e, "Sharing"));
    }
    setBusy(false);
  };
  const allOptions: { value: ShareTo; label: string }[] = [
    ...(solo
      ? []
      : [
          { value: "workspace" as const, label: "Workspace" },
          { value: "person" as const, label: "Person" },
          ...(groups.length?[{value:"team" as const,label:"Team"}]:[]),
        ]),
    { value: "agent", label: "Agent" },
    ...(isFile || item.app === "drive" ? [{ value: "link" as const, label: "Link" }] : []),
  ];
  const options=limited?allOptions.filter(o=>o.value==="person"||o.value==="team"):teamInternal?allOptions.filter(o=>o.value!=="link"&&o.value!=="request"):allOptions;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Share ${item.name}`}
      footer={
        <>
          <Button onClick={onClose}>Done</Button>
          {!external&&!issued&&!readOnly&&!pauseGrants && (
            <Button variant="primary" disabled={!ready || busy} onClick={() => void share()}>
              Share
            </Button>
          )}
        </>
      }
    >
      <div className="files-share flex flex-col gap-4" aria-busy={busy} inert={busy}>
        <p className="files-scope">{limited?"Limited access · Only the owner can share with workspace members or teams. Parent links and public links do not apply.":baseAudience(item,workspace,solo)}</p>
        {rules.error&&<p role="alert">Sharing settings are unavailable. <button className="files-link" onClick={rules.reload}>Retry</button></p>}
        {rules.data?.manager&&!limited&&!rules.data.inherited&&<label className="flex gap-2 items-center t-meta"><input type="checkbox" checked={!rules.data.locked} onChange={e=>void changeRules(e.currentTarget.checked)}/>Allow editors to change sharing{isFile?"":" in this folder and its contents"}</label>}
        {rules.data?.manager&&item.app==="drive"&&<DeliveryControls item={item} refresh={()=>{rules.reload();onChange();}}/>}
        {rules.data?.inherited&&<p className="files-notice">A parent folder limits changes to managers.</p>}
        {readOnly?<><p className="files-notice">Ask a manager to change access.</p><Shares id={item.id} shares={shares}/></>:<>
        {isFile&&item.app==="drive"&&!limited&&<ConnectedApps file={item.id}/>}
        {!isFile&&!external&&!limited&&!teamInternal&&item.app==="drive"&&!item.sharedSpace&&rules.data?.canShare&&
          <div><button type="button" className="files-link" onClick={()=>reviewLinks(true)}>Upload history</button></div>}
        {history&&<Suspense fallback={<p role="status">Opening upload history…</p>}>
          <UploadLinks folder={item.id} name={item.name} close={()=>reviewLinks(false)} revoked={id=>{
            setIssued(value=>value?.id===id?null:value);
            setAdded(list=>list.filter(s=>s.id!==id));
            detail.reload();
            onChange();
          }}/>
        </Suspense>}
        {!teamInternal&&item.app==="drive"&&!limited&&<div><button type="button" className="files-link" onClick={()=>outside(!external)}>{external?"‹ Other sharing options":pauseInvites?"Review existing invitations":isFile&&visitPolicy.data?.visitorCodes?"Invite an account or guest by email":"Invite an Admetos account by email"}</button></div>}
        {!external&&!pauseGrants&&item.app==="drive"&&(!solo||!pauseInvites)&&<div>
          <button type="button" className="files-link" disabled={!rules.data?.canShare||!!rules.error} onClick={()=>attend(true)}>Share with meeting attendees</button>
        </div>}
        {many&&members.data&&<Suspense fallback={<p role="status">Opening people…</p>}>
          <SharePeople item={item} directory={members.data}
            initial={{who:to==="person"?who:"",role,expires:expiry.value,notify,message}}
            refresh={()=>{members.reload();detail.reload();rules.reload();onChange();}}
            close={shared=>{
              selectMany(false);
              if(shared){setWho("");setFind("");setMessage("");setNotify(false);expiry.reset();}
            }}/>
        </Suspense>}
        {meeting&&<Suspense fallback={<p>Opening meeting review…</p>}><Attendees item={item} shares={shares}
           canInvite={!!rules.data?.manager} internalOnly={!!limited||pauseInvites} close={()=>attend(false)}
           refresh={()=>{detail.reload();onChange();}}/></Suspense>}
        {external?<InviteAccounts paused={pauseInvites} item={item.id} folder={!isFile} refresh={onChange}/>:pauseGrants?<p className="files-notice">Workspace rules prevent new access. You can still remove existing access.</p>:<>
        <Segmented
          label="Share with"
          value={to === "request" ? "link" : to}
          onChange={(v) => {
            setTo(v);setNotify(false);setMessage("");expiry.reset();
            setWho("");
            setFind("");
            setIssued(null);
            if (v === "link") setRole("viewer");
            if (v === "request" && days === "90") setDays("30");
          }}
          options={options}
        />
        {prevented&&<p className="files-notice">File or workspace restrictions prevent sharing this way. Choose a different audience or contact the manager.</p>}
        {finding ? (
          <>
            <PersonPicker directory={members.data} find={find} setFind={setFind} who={who} pick={setWho}
              omit={shares.flatMap(s=>s.kind==="person"&&s.ref?[s.ref]:[])}/>
            {item.app==="drive"&&!recipient&&!solo&&rules.data?.canShare&&!rules.error&&!pauseGrants&&people&&people.length>2&&
              <div><button type="button" className="files-link" disabled={!!expiry.error} onClick={()=>selectMany(true)}>
                {picked?"Add another person":"Share with several people"}
              </button></div>}
          </>
        ) : to === "person" || to === "agent" || to==="team" ? (
          choices && choices.length ? (
            <FilterMenu
              label={to === "team" ? "Team" : to === "person" ? "Person" : "Agent"}
              value={who}
              onChange={setWho}
              options={[{ value: "", label: to==="team" ? "Choose a team" : to === "person" ? "Choose a person" : "Choose an agent" }, ...choices]}
            />
          ) : (
            <label className="flex flex-col gap-1.5">
              <span className="t-meta text-faint">{to === "person" ? "Person id" : "Agent id"}</span>
              <input
                className={inputCls}
                value={who}
                onChange={(e) => setWho(e.target.value)}
                placeholder={to === "agent" ? "agt_" : ""}
                autoComplete="off"
              />
            </label>
          )
        ) : null}
        {!isFile && (to === "link" || to === "request") && (
          <>
            <Segmented
              label="Link access"
              value={to}
              onChange={(mode) => {
                setTo(mode);
                setIssued(null);
                setRole("viewer");
                if (mode === "request" && days === "90") setDays("30");
              }}
              options={[
                { value: "link", label: "View link" },
                { value: "request", label: "Upload link" },
              ]}
            />
            <p className="t-meta text-muted-foreground">
              {to === "request"
                ? "Anyone with this link can send files here. They can’t see what’s in the folder."
                : "Anyone with this link can view and download files in this folder and its subfolders, including files added before it expires. They can’t make changes."}
            </p>
          </>
        )}
        {to === "link" && isFile ? (
          // An edit link (ADR 0053 decision 24) lasts a week at most.
          <Segmented
            label="Access"
            value={role}
            onChange={(v) => {
              setIssued(null);
              setRole(v);
              if (v === "editor" && Number(days) > 7) setDays("7");
            }}
            options={[
              { value: "viewer", label: "Can view" },
              { value: "editor", label: "Can edit" },
            ]}
          />
        ) : null}
        {blocked ? (
          // Whether links may allow editing at all is the workspace's choice, so it is asked about the workspace, by name.
          manager ? (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-2.5 text-[0.8125rem]">
              <span className="min-w-0">Allow edit links in {workspace}?</span>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setBusy(true);
                  client.driveSetEditLinks(true).then(
                    () => {
                      setAllow(true);
                      setBusy(false);
                      onEditLinks();
                    },
                    (err: unknown) => {
                      setBusy(false);
                      setError(failed(err, "Allowing edit links"));
                    },
                  );
                }}
              >
                Allow
              </Button>
            </div>
          ) : (
            <p className="text-[0.8125rem] text-muted-foreground">Ask an owner to allow edit links.</p>
          )
        ) : null}
        {to === "link" || to === "request" ? (
          <Segmented
            label="Link lasts"
            value={days}
            onChange={(v) => {
              setIssued(null);
              setDays(v);
            }}
            options={(to === "request" ? REQUEST_DAYS : to === "link" && role === "editor" ? DAYS.filter((d) => Number(d) <= 7) : DAYS).map(
              (d) => ({ value: d, label: d === "1" ? "1 day" : `${d} days` }),
            )}
          />
        ) : (
          <Segmented
            label="Access"
            value={role}
            onChange={setRole}
            options={[
              { value: "viewer", label: "Can view" },
              { value: "commenter", label: "Can comment" },
              { value: "editor", label: "Can edit" },
            ]}
          />
        )}
        {existing&&<p className="files-notice">This {to} already has direct access. Use Change under Shared with to adjust their role or expiry.</p>}
        {!existing&&to==="person" && picked && <AccessLine key={who} id={item.id} user={who} proposed={role} expires={expiry.value}/>}
        {!existing&&to==="agent"&&/^agt_[A-Za-z0-9_]{8,64}$/.test(who)&&<AccessLine key={who} id={item.id} agent={who} proposed={role} expires={expiry.value}/>}
        {!existing&&(to==="person"||to==="agent"||to==="team")&&who&&<div className="files-form-stack">
          {to==="team"&&<p>Everyone on this team, including future members, gets this role. Leaving the team ends this grant for that person. Other access still applies.</p>}
          <ExpiryField state={expiry}/>
          {to==="person"&&<><label><input type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/> Notify in Files inbox</label>
          {notify&&<label>Message (optional)<textarea rows={2} aria-label="Share message" maxLength={500} value={message} onChange={e=>setMessage(e.target.value)}/></label>}</>}
        </div>}
        {to === "request" ? (
          <>
          <fieldset disabled={!!issued} className="flex flex-wrap gap-3">
            <legend className="mb-2 t-meta font-medium">Upload limits for this link</legend>
            <label className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="t-meta text-faint">Files</span>
              <input type="number" inputMode="numeric" aria-label="Maximum files" className={inputCls+" min-w-0 w-full"}
                value={filesCap} onChange={e=>setFilesCap(e.target.value)} min="1" max="1000" step="1"/>
            </label>
            <label className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="t-meta text-faint">Total MiB</span>
              <input type="number" inputMode="numeric" aria-label="Total upload limit in MiB" className={inputCls+" min-w-0 w-full"}
                value={sizeCap} onChange={e=>setSizeCap(e.target.value)} min="1" max="10240" step="1"/>
            </label>
          </fieldset>
          {invalidCaps?<p role="alert">Choose 1–1,000 files and 1–10,240 MiB in whole numbers.</p>:
            <small className="text-muted-foreground">Each upload uses space in this account. One GiB is 1,024 MiB.</small>}
          <label className="flex flex-col gap-1.5">
            <span className="t-meta text-faint">Note</span>
            <input
              className={inputCls}
              value={note}
              onChange={(e) => {
                setIssued(null);
                setNote(e.target.value);
              }}
              maxLength={200}
              autoComplete="off"
            />
          </label>
          </>
        ) : null}
        {issued ? (
          <div className="flex flex-col gap-1.5">
            <span className="t-meta text-faint">Copy it now. It is not shown again.</span>
            <div className="flex items-center gap-2">
              <input
                className={cx(inputCls, "min-w-0 flex-1")}
                ref={linkField}
                readOnly
                value={issued.url}
                aria-label="Link"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button variant="primary" onClick={() => void copyLink()}>
                <Copy />
                <span aria-live="polite">{issued.copied ? "Copied" : "Copy"}</span>
              </Button>
            </div>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="t-meta text-destructive">
            {error}
          </p>
        ) : null}
        </>}
        {!external && shares.length ? (
          <div>
            <h3 className="t-meta mb-1.5 text-faint">Shared with</h3>
            <Shares
              id={item.id}
              reload={pauseGrants?undefined:()=>{detail.reload();onChange();}}
              shares={shares}
              onRemove={async (s) => {
                setError(null);
                try {
                  await client.driveUnshare(s.id);
                  setIssued((value) => (value?.id === s.id ? null : value));
                  setAdded((a) => a.filter((x) => x.id !== s.id));
                  detail.reload();
                  onChange();
                } catch (e) {
                  setError(failed(e, "Removing access"));
                }
              }}
            />
          </div>
        ) : null}
        </>}
      </div>
    </Modal>
  );
}

export function Author({ d, compact = false }: { d: DriveItem; compact?: boolean }) {
  const label = authorOf(d);
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      {d.by.kind === "user" ? (
        d.by.name ? (
          <Avatar actor={{ type: "user", name: d.by.name }} size={20} />
        ) : (
          <span className="feed-bot rounded-full !size-5">
            <Person size={12} />
          </span>
        )
      ) : d.by.kind === "agent" ? (
        <span className="feed-bot rounded-full !size-5">
          <Bot size={12} />
        </span>
      ) : d.by.kind === "link" ? (
        <span className="feed-bot rounded-full !size-5">
          <Upload size={12} />
        </span>
      ) : (
        <BrandLogo brand={d.app} size={20} />
      )}
      <bdi title={label} className={`truncate ${d.by.name ? "" : "text-muted-foreground"}`}>
        {compact && d.by.self && d.by.kind === "user" ? "You" : label}
      </bdi>
    </span>
  );
}
