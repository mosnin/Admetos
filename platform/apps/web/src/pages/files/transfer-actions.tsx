import { personalAudience, workspaceAudience } from "../../lib/files-destination";
import {allowed} from "./team-rights";
import { useEffect, useState } from "react";
import type { DriveItem, DrivePlace, DriveCopyPlan } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { failed } from "./actions";
import type { Commands } from "./commands";
import { SymbolIcon } from "./symbol";
import { useOrganizer } from "./organization";

type Role = "viewer" | "commenter" | "editor";
export type ClipboardItems = { items: DriveItem[]; cut: boolean };
export type Delivery =
  | { kind: "share"; items: DriveItem[]; member?: string; role?: Role }
  | { kind: "copy" | "move" | "shortcut"; items: DriveItem[]; to: DrivePlace; name: string };
type Review = { item: DriveItem; reason?: string; note?: string; plan?: DriveCopyPlan };
type Outcome = { ok: boolean; text: string };
const roles = { none: "No access", viewer: "Can view", commenter: "Can comment", editor: "Can edit" };
const score = { none: 0, viewer: 1, commenter: 2, editor: 3 };
const verbs = { share: "Share", copy: "Copy", move: "Move", shortcut: "Add shortcuts" };
export function canUseFileKeys(e: KeyboardEvent) {
  const target = e.target;
  return (
    !e.defaultPrevented &&
    !e.altKey &&
    (e.metaKey || e.ctrlKey) &&
    !e.isComposing &&
    !(target instanceof Element && target.closest("input:not([type=checkbox]),select,textarea,[contenteditable=true],[role=menu],dialog")) &&
    !document.querySelector("dialog[open],[role=menu]") &&
    !window.getSelection()?.toString()
  );
}
/** The clipboard is in memory in one signed-in Files scope. It never stores
 * bearer URLs and cannot carry metadata across sign-out or workspace changes. */
export function ClipboardBar({ commands, here, label, writable }: { commands: Commands; here: DrivePlace; label: string; writable: boolean }) {
  const clip = commands.clip;
  const paste = (shortcut = false) => {
    if (!clip || !writable || commands.busy) return;
    commands.setDelivery({ kind: shortcut ? "shortcut" : clip.cut ? "move" : "copy", items: clip.items, to: here, name: label });
  };
  useEffect(() => {
    if (!clip) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open],[role=menu]")) return;
      if (e.key === "Escape" && !(e.target as Element)?.closest("input,textarea,select,[contenteditable=true]")) {
        commands.setClip(undefined);
        return;
      }
      if (!canUseFileKeys(e) || !writable) return;
      if (e.key.toLowerCase() === "v") {
        e.preventDefault();
        paste(e.shiftKey);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!clip) return null;
  return (
    <div className="files-clipboard" role="region" aria-label="Clipboard">
      <span>
        {clip.items.length === 1 ? clip.items[0]?.name : clip.items.length + " items"} · {clip.cut ? "Cut" : "Copied"}
      </span>
      {writable ? (
        <>
          <Button size="sm" variant="primary" onClick={() => paste()}>
            Paste here
          </Button>
          <Button size="sm" variant="ghost" onClick={() => paste(true)}>
            Paste as shortcut
          </Button>
        </>
      ) : (
        <small>Open a writable folder to paste</small>
      )}
      <button className="files-glyph" type="button" aria-label="Clear clipboard" onClick={() => commands.setClip(undefined)}>
        <SymbolIcon name="close" size={16} />
      </button>
    </div>
  );
}
export function ReviewDelivery({ request, commands }: { request: Delivery; commands: Commands }) {
  const client = useClient(),
    { viewer } = useShell();
  const { personal, workspace, spaceName } = useOrganizer();
  const sharing = request.kind === "share";
  const directory = useResource(!sharing || personal ? "members:none" : "members", (c) =>
    !sharing || personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const people = directory.data?.members.filter((m) => m.id.startsWith("usr_") && !m.invited && m.id !== viewer?.person.id) ?? [];
  const [folderWide, publish]=useState(false);
  const [member, person] = useState(sharing ? (request.member ?? "") : "");
  const [role, level] = useState<Role>(sharing ? (request.role ?? "viewer") : "viewer");
  const [rows, setRows] = useState<Review[]>();
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, finish] = useState(false);
  const [excluded, exclude] = useState<Set<string>>(new Set());
  const [showSkipped, filter] = useState(false);
  const to = request.kind === "share" ? undefined : request.to;
  const verb = verbs[request.kind];
  const items = request.items;
  const check = async (item: DriveItem): Promise<Review> => {
    try {
      if (item.trashedAt) return { item, reason: "In Trash" };
      if (request.kind === "share") {
        if (!allowed(item,"share")) return { item, reason: "No permission to share" };
        const result = await client.files({ op: "access", id: item.id, user: member });
        if (score[result.role] >= score[role]) return { item, reason: "Already has access · " + roles[result.role] };
        if (result.sources.some((s) => s.grant)) return { item, reason: "Existing direct grant · edit it in Share" };
        return { item, note: roles[result.role] + " → " + roles[role] };
      }
      if (item.id === request.to.folder) return { item, reason: "This is the destination" };
      if (request.kind === "move") {
        if (!allowed(item,"arrange") || item.sharedSpace || !item.space) return { item, reason: "No permission to move" };
        if (item.space !== request.to.space) return { item, reason: "Choose Copy to move across spaces" };
        if (item.folder === request.to.folder) return { item, reason: "Already here" };
        return { item };
      }
      if (request.kind === "shortcut") return { item, note: folderWide ? "Folder shortcut" : "Personal shortcut" };
      if (item.kind === "folder") {
        const plan = await client.drivePlanCopy(item.id, request.to);
        return {
          item,
          plan,
          note: plan.files + " files · " + plan.folders + " folders" + (plan.left ? " · " + plan.left + " unavailable" : ""),
        };
      }
      return { item, note: "Current version only" };
    } catch (err) {
      return { item, reason: failed(err, "Review") };
    }
  };
  useEffect(() => {
    setRows(undefined);
    exclude(new Set());
    filter(false);
    if (sharing && !member) return;
    let stopped = false;
    void (async () => {
      const checked: Review[] = [];
      for (let i = 0; i < items.length && !stopped; i += 4) checked.push(...(await Promise.all(items.slice(i, i + 4).map(check))));
      if (!stopped) setRows(checked);
    })();
    return () => {
      stopped = true;
    };
  }, [member, role, request, folderWide]);
  const selected = rows?.filter((r) => !r.reason && !excluded.has(r.item.id)) ?? [];
  const undo: (() => Promise<unknown>)[] = [];
  const close = () => {
    if (!busy) commands.setDelivery(undefined);
  };
  const submit = async () => {
    if (busy || !selected.length || !rows) return;
    setBusy(true);
    const outcomes: Outcome[] = [];
    const update = (ok: boolean, text: string) => {
      outcomes.push({ ok, text });
      setOutcomes([...outcomes]);
    };
    for (const { item, plan, reason } of rows) {
      if (reason || excluded.has(item.id)) {
        update(false, reason ?? "Excluded");
        continue;
      }
      try {
        if (request.kind === "share") {
          // Recheck immediately before writing so a new direct grant is never downgraded.
          const info = await client.files({ op: "access", id: item.id, user: member });
          if (score[info.role] >= score[role] || info.sources.some((s) => s.grant)) {
            update(false, "Access changed · review Share");
            continue;
          }
          const { share } = await client.driveShare(item.id, { kind: "person", id: member }, role);
          undo.unshift(() => client.driveUnshare(share.id));
          update(true, "Shared · " + roles[role]);
        } else if (request.kind === "shortcut") {
          const location = request.to.folder ?? request.to.space;
          if (folderWide) {
            const {id} = await client.files({op:"publishShortcut",location,target:item.id,confirm:true});
            if(id) undo.unshift(()=>client.files({op:"changeShortcut",id,location,revision:0,change:"remove",label:null}));
            update(!!id,id ? "Added to this folder" : "Already linked");
            continue;
          }
          const result = await client.files({ op: "bookmark", location, ids: [item.id] });
          if (result.changed)
            undo.unshift(() => client.files({ op: "bookmark", location: request.to.folder ?? request.to.space, ids: [item.id], remove: true }));
          update(!!result.changed, result.changed ? "Shortcut added" : "Already linked");
        } else if (request.kind === "move") {
          await client.driveMove(item.id, request.to.folder);
          undo.unshift(() => client.driveMove(item.id, item.folder ?? null));
          update(true, "Moved");
        } else if (plan) {
          const { count, digest } = plan;
          const result = await client.driveApplyPlan({ plan: plan.plan, digest, count });
          if (result.applied) undo.unshift(() => client.driveApplyPlan(result.undo));
          update(!!result.applied, result.applied + " copied" + (result.skipped ? " · " + result.skipped + " skipped" : ""));
        } else {
          const copied = await client.driveCopy(item.id, request.to, item.versionId);
          undo.unshift(() => client.driveTrash(copied.id));
          update(true, "Copied");
        }
      } catch (err) {
        update(false, failed(err, verb));
      }
    }
    if (request.kind === "move" && commands.clip?.items === items) {
      const left = items.filter((_, i) => !outcomes[i]?.ok);
      commands.setClip(left.length ? { items: left, cut: true } : undefined);
    }
    const completed = outcomes.filter((r) => r.ok).length;
    commands.refresh();
    if (completed)
      commands.setStatus({
        text: completed + " completed" + (completed < items.length ? " · " + (items.length - completed) + " skipped" : ""),
        undo: async () => {
          let misses = 0;
          for (const work of undo)
            try {
              await work();
            } catch {
              misses++;
            }
          if (misses) commands.setError("Couldn’t undo " + misses + " changes. Review the affected items.");
        },
      });
    setBusy(false);
    finish(true);
  };
  const skipped = done ? outcomes.filter((s) => !s.ok).length : (rows?.length ?? 0) - selected.length;
  const audience =
    to?.space === "private"
      ? to.folder
        ? "People with access to this folder may also see these items."
        : "Only you, unless you share."
      : personal
        ? personalAudience
        : to?.space === "workspace"
          ? workspaceAudience(workspace)
          : to
            ? spaceName(to.space) + " members have access according to their library roles."
            : "";
  return (
    <Modal
      open
      title={done ? verb + " results" : verb + " · " + items.length + " item" + (items.length === 1 ? "" : "s")}
      onClose={close}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {done ? "Done" : "Cancel"}
          </Button>
          {!done && (
            <Button
              variant="primary"
              loading={busy}
              disabled={!selected.length || (sharing && (directory.error != null || !people.some((m) => m.id === member)))}
              onClick={() => void submit()}
            >
              {verb} {selected.length || ""}
            </Button>
          )}
        </>
      }
    >
      <div className="files-form-stack">
        {sharing ? (
          <>
            {!people.length && directory.status !== "loading" ? (
              <p>There are no other active members. Share individual items by link or invitation.</p>
            ) : (
              <>
                <label>
                  Share with
                  <select disabled={busy || done} aria-label="Share with" value={member} onChange={(e) => person(e.target.value)}>
                    <option value="">Choose a workspace member</option>
                    {people.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.email} · {m.email}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Role
                  <select disabled={busy || done} aria-label="Role" value={role} onChange={(e) => level(e.target.value as Role)}>
                    <option value="viewer">Can view</option>
                    <option value="commenter">Can comment</option>
                    <option value="editor">Can edit</option>
                  </select>
                </label>
                <p>Sharing a folder includes its contents. Existing access is preserved.</p>
              </>
            )}
          </>
        ) : (
          <div>
            <b>Destination · {request.name}</b>
            {request.kind==="shortcut"&&!personal&&(to?.folder||to?.space!=="private")&&(
              <label className="files-shortcut-choice"><input type="checkbox" disabled={busy||done} checked={folderWide} onChange={e=>publish(e.currentTarget.checked)}/> Show shortcuts to others in this location</label>
            )}
            <p>
              {request.kind === "shortcut"
                ? folderWide ? "People can use a shortcut if they already have access to both this location and the original. This does not share the original." : "Only you see these shortcuts. Access to originals stays unchanged."
                : audience +
                  " " +
                  (request.kind === "copy"
                    ? "New copies have their own sharing and history."
                    : "Inherited permissions may change. Direct grants stay with the originals.")}
            </p>
          </div>
        )}
        {rows ? (
          <>
            <div className="files-label-line">
              <b>
                {done ? items.length - skipped + " completed" : busy ? outcomes.length + " of " + items.length : selected.length + " ready"} ·{" "}
                {skipped} skipped
              </b>
              {!!skipped && (
                <button className="files-link" onClick={() => filter(!showSkipped)}>
                  {showSkipped ? "Show all" : "Show skipped"}
                </button>
              )}
            </div>
            <ul className="files-outcomes">
              {rows.map(({ item, note, reason }, index) => {
                const result = outcomes[index],
                  ignore = reason || excluded.has(item.id);
                if (showSkipped && !(result ? !result.ok : ignore)) return null;
                return (
                  <li key={item.id}>
                    {!done && (
                      <input
                        type="checkbox"
                        aria-label={"Include " + item.name}
                        checked={!ignore}
                        disabled={!!reason || busy}
                        onChange={(e) => {
                          const next = new Set(excluded);
                          if (e.target.checked) next.delete(item.id);
                          else next.add(item.id);
                          exclude(next);
                        }}
                      />
                    )}
                    <div>
                      <span dir="auto">{item.name}</span>
                      <p>{result?.text ?? reason ?? note}</p>
                    </div>
                    {result?.ok && <SymbolIcon name="check" />}
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          (!sharing || member) && <p role="status">Checking access and destinations…</p>
        )}
      </div>
    </Modal>
  );
}
