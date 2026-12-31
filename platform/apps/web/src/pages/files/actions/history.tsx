import { useState } from "react";
import { Button } from "../../../components/ui";
import type { DriveActivityRow } from "../../../client/types";
import { useClient, useResource } from "../../../lib/data";
import { EmptyNote } from "../../../components/page";
import { Load } from "../../../components/load";
import { stamp } from "../../../lib/format";
import { Sheet } from "../../../components/sheet";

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
  "library.transferred": (it) => "moved " + (it || "this item") + " into a team library",
  "file.described": (it) => (it ? "updated the description of " + it : "updated the description"),
  "file.labeled": (it) => (it ? "changed labels on " + it : "changed a label"),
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
  if (r.status === "error" && r.error.code === "forbidden")
    return <EmptyNote>Only owners and admins see the workspace's activity.</EmptyNote>;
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
