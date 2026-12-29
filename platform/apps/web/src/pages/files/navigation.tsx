import { useState, type ReactNode, useEffect } from "react";
import type { DriveAt } from "../../client/port";
import type { DriveItem, DriveSpaceChoice, DriveUsageView } from "../../client/types";
import { Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { SymbolIcon, type Glyph } from "./symbol";
import { useOrganizer, Place } from "./organization";
import { StorageButton } from "./storage";
import { type View, Tile } from "./browser";
import {OfflineButton} from "./offline";
import type { Destination } from "../drive";

export function NavigationToggle() {
  const { settings, openDrawer, save } = useOrganizer();
  return (
    <>
      <button
        className="files-glyph files-wide-toggle"
        type="button"
        title={settings.rail ? "Hide locations" : "Show locations"}
        aria-label={settings.rail ? "Hide locations" : "Show locations"}
        aria-expanded={settings.rail}
        onClick={() => save({ rail: !settings.rail })}
      >
        <SymbolIcon name="nav" />
      </button>
      <button
        className="files-glyph files-drawer-toggle"
        type="button"
        aria-label="Locations"
        aria-haspopup="dialog"
        onClick={() => openDrawer(true)}
      >
        <SymbolIcon name="nav" size={20} />
      </button>
    </>
  );
}

function Tree({ space, parent, depth = 0 }: { space: DriveSpaceChoice; parent?: string; depth?: number }) {
  const { visit, tick } = useOrganizer();
  const [cursor, next] = useState<string>();
  const client = useClient();
  const tree = useResource(["files:branch", space, parent, cursor, tick].join(":"), (c) =>
    c.drive({ space, folder: parent, cursor, browse: { sort: "name", ascending: true, filters: { type: "folder" } } }),
  );
  const [branch, expand] = useState<string>();
  return (
    <div className="files-nav-tree">
      {tree.status === "loading" ? (
        <span>Loading folders…</span>
      ) : tree.error ? (
        <button onClick={tree.reload}>Retry</button>
      ) : !tree.data?.items.length ? (
        <span>No folders</span>
      ) : null}
      {tree.data?.items.map((d) => (
        <div key={d.id} className="files-tree-branch">
          {depth < 3 && (
            <button
              aria-label={(branch === d.id ? "Collapse " : "Expand ") + d.name}
              aria-expanded={branch === d.id}
              onClick={() => expand(branch === d.id ? undefined : d.id)}
            >
              <SymbolIcon name={branch === d.id ? "down" : "right"} size={13} />
            </button>
          )}
          <button
            title={d.name}
            aria-label={"Go to " + d.name}
            onClick={() => {
              void client.drivePreference(d.id, "open").catch(() => {});
              visit({ space, folder: d.id });
            }}
          >
            <span dir="auto">{d.name}</span>
          </button>
          {branch === d.id && <Tree parent={d.id} space={space} depth={depth + 1} />}
        </div>
      ))}
      {cursor && <button onClick={() => next(undefined)}>First folders</button>}
      {tree.data?.cursor && <button onClick={() => next(tree.data!.cursor)}>More folders</button>}
    </div>
  );
}

interface NavProps {
  inbox: boolean;
  at: DriveAt;
  view: View;
  overview: boolean;
  space: DriveSpaceChoice;
  usage?: DriveUsageView;
}
export function Navigation(props: NavProps) {
  const { settings, drawer, openDrawer } = useOrganizer();
  return (
    <>
      {settings.rail && (
        <aside className="files-locations">
          <NavBody {...props} />
        </aside>
      )}
      {drawer && (
        <Modal open title="Locations" onClose={() => openDrawer(false)}>
          <div className="files-drawer">
            <NavBody {...props} />
          </div>
        </Modal>
      )}
    </>
  );
}
function NavBody({ at, view, space, overview, usage, inbox }: NavProps) {
  const { personal, workspace, visit, profile, pending, show, editGroup, spaces, openDrawer } = useOrganizer();
  const [branch, expand] = useState<string>();
  const [teams, setTeams] = useState(false);
  const link = (symbol: Glyph, label: string, to: Destination, active: boolean, aria = label, right?: ReactNode) => (
    <div className="files-nav-line" key={to.collection ?? label} data-current={active}>
      <button type="button" aria-label={aria} title={label} aria-current={active ? "page" : undefined} onClick={() => visit(to)}>
        <SymbolIcon name={symbol} size={17} />
        <span dir="auto">{label}</span>
      </button>
      {right}
    </div>
  );
  const root = (key: DriveSpaceChoice, label: string, icon: Glyph) => (
    <div key={key}>
      {link(
        icon,
        label,
        { view: "home", space: key },
        !inbox && !overview && view === "home" && key === space,
        label,
        <button
          aria-label={(branch === key ? "Collapse " : "Expand ") + label}
          aria-expanded={branch === key}
          onClick={() => expand(branch === key ? undefined : key)}
        >
          <SymbolIcon name={branch === key ? "down" : "right"} size={14} />
        </button>,
      )}
      {branch === key && <Tree space={key} />}
    </div>
  );
  return (
    <nav className="files-nav" aria-label="Files">
      <div className="files-nav-main">
        {link("home", "Home", { overview: true, space: "workspace" }, overview, "Files home")}
        {root("workspace", personal ? "My files" : workspace + " workspace", "folder")}
        {!personal && root("private", "Only me", "lock")}
        {spaces.length > 2 && (
          <>
            <div className="files-nav-line">
              <button onClick={() => setTeams(!teams)} aria-expanded={teams}>
                <SymbolIcon name="people" size={17} />
                <span>Team spaces</span>
                <SymbolIcon name={teams ? "down" : "right"} size={14} />
              </button>
            </div>
            {teams && spaces.slice(2).map((s) => root(s.value, s.label, "folder"))}
          </>
        )}
        <hr />
        {link("inbox", "Inbox" + (pending ? " (" + pending + ")" : ""), { inbox: true }, inbox, "Files inbox")}
        {link("people", "Shared with me", { view: "shared" }, view === "shared")}
        {link("recent", "Recent", { view: "recent" }, view === "recent")}
        {link("star", "Starred", { view: "starred" }, view === "starred")}
        <OfflineButton close={()=>openDrawer(false)}/>
        {link("grid", "App files", { view: "apps" }, view === "apps")}
        {link("bin", "Trash", { view: "trash", appTrash: view === "apps" }, view === "trash")}
        <div className="files-nav-line files-drawer-workspace">
          <button type="button" aria-haspopup="dialog" onClick={()=>{openDrawer(false);show("workspaces")}}>
            <SymbolIcon name="people" size={17}/><span>Switch workspace</span>
          </button>
        </div>
      </div>
      <div className="files-nav-groups">
        <div className="files-nav-section">
          <h3>My collections</h3>
          <button
            type="button"
            aria-label="New collection"
            title="New collection"
            onClick={() => {
              openDrawer(false);
              show("addGroup");
            }}
          >
            <SymbolIcon name="add" size={16} />
          </button>
        </div>
        {profile.collections.length === 0 ? (
          <button
            className="files-nav-add"
            onClick={() => {
              openDrawer(false);
              show("addGroup");
            }}
          >
            <SymbolIcon name="collection" size={17} />
            Create collection
          </button>
        ) : (
          profile.collections.map((c) =>
            link(
              "collection",
              c.name,
              { view: "collection", collection: c.id },
              at.collection === c.id,
              c.name,
              <button
                aria-label={"Edit collection " + c.name}
                onClick={() => {
                  openDrawer(false);
                  editGroup(c);
                }}
              >
                ···
              </button>,
            ),
          )
        )}
      </div>
      <div className="files-nav-meter" data-current={view === "storage"}>
        <StorageButton usage={usage} open={() => visit({ view: "storage" })} />
      </div>
    </nav>
  );
}

function highlights(at: DriveAt, tick: number) {
  return { at, key: "files:home:" + at.highlights + ":" + tick };
}
export function Suggestions({ open }: { open: (item: DriveItem, all: DriveItem[]) => void }) {
  const { visit, rootName, dismiss, inspect, commands, tick, save } = useOrganizer();
  const client = useClient();
  const recentFolders = highlights({ view: "recent", highlights: "folders" }, tick);
  const recentFiles = highlights({ view: "recent", highlights: "files" }, tick);
  const folders = useResource(recentFolders.key, (c) => c.drive(recentFolders.at));
  const files = useResource(recentFiles.key, (c) => c.drive(recentFiles.at));
  const [folded, fold] = useState(false);
  const suggested = files.data?.items.slice(0, 4) ?? [],
    dirs = folders.data?.items.slice(0, 3) ?? [];
  if (!suggested.length && !dirs.length) return null;
  return (
    <section aria-label="Suggestions" className="files-suggestions">
      {!!dirs.length && (
        <>
          <div className="files-suggest-title">
            <h3>Recent folders</h3>
            <button onClick={() => visit({ view: "recent" })}>See all recent</button>
          </div>
          <div className="files-suggest-folders">
            {dirs.map((f) => (
              <div key={f.id}>
                <button
                  type="button"
                  onClick={() => {
                    void client.drivePreference(f.id, "open").catch(() => {});
                    visit({ folder: f.id, space: f.space });
                  }}
                >
                  <span>
                    <SymbolIcon name="folder" size={25} />
                  </span>
                  <span>
                    <strong dir="auto">{f.name}</strong>{" "}
                    <small>
                      {rootName(f)}
                      {f.parentName ? " / " + f.parentName : ""}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="files-glyph"
                  title="Hide suggestion"
                  aria-label={"Hide suggestion " + f.name}
                  onClick={() => void dismiss(f.id)}
                >
                  <SymbolIcon name="close" size={14} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {!!suggested.length && (
        <>
          <div className="files-suggest-title">
            <button className="files-suggest-heading" type="button" aria-expanded={!folded} onClick={() => fold(!folded)}>
              <h3>Continue working</h3>
              <SymbolIcon name={folded ? "right" : "down"} size={14} />
            </button>
            <button onClick={() => save({ suggestions: false })}>Hide suggestions</button>
          </div>
          {!folded && (
            <div className="files-continue">
              <div className="files-continue-head">
                <span>Name</span>
                <span>Why it appears</span>
                <span>Location</span>
              </div>
              {suggested.map((d) => {
                const seen = d.openedAt && d.openedAt >= d.updatedAt;
                const reason =
                  (seen ? "You opened " : "Modified ") +
                  stamp(seen ? d.openedAt! : d.updatedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());
                return (
                  <div className="files-continue-row" key={d.id}>
                    <div className="files-resume">
                      <Tile d={d} />
                      <span>
                        <button data-resume={d.id} type="button" aria-label={"Continue with " + d.name} onClick={() => open(d, suggested)}>
                          <strong dir="auto">{d.name}</strong>
                        </button>
                        <small>{reason}</small>
                      </span>
                    </div>
                    <span className="files-reason">{reason}</span>
                    <Place d={d} />
                    <div className="files-resume-actions">
                      {d.readOnly ? (
                        <button title="Details" data-inspect={d.id} aria-label={"Inspect suggestion " + d.name} onClick={() => inspect(d, true)}>
                          <SymbolIcon name="info" size={16} />
                        </button>
                      ) : (
                        <button title="Share" aria-label={"Share suggestion " + d.name} onClick={() => commands.setSharing(d)}>
                          <SymbolIcon name="person" size={16} />
                        </button>
                      )}
                      <button
                        title="Copy link"
                        aria-label={"Copy link for suggestion " + d.name}
                        onClick={() => commands.run("link", [d], { space: d.space ?? "workspace", folder: d.folder ?? null })}
                      >
                        <SymbolIcon name="link" size={16} />
                      </button>
                      <button title="Hide suggestion" aria-label={"Hide suggestion " + d.name} onClick={() => void dismiss(d.id)}>
                        <SymbolIcon name="close" size={15} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function Shortcuts({ location, open }: { location: string; open: (d: DriveItem, all: DriveItem[]) => void }) {
  const { commands, tick, visit } = useOrganizer();
  const client = useClient();
  const resource = useResource("files:shortcuts:" + location, (c) => c.files({ op: "shortcuts", location }));
  useEffect(() => {
    if (tick) resource.reload();
  }, [tick]);
  if (!resource.data?.length) return null;
  return (
    <section className="files-shortcuts" aria-label="My shortcuts">
      <h3>My shortcuts</h3>
      <div>
        {resource.data.map((r) => (
          <div key={r.id}>
            <button
              disabled={!r.target}
              title={r.target?.name}
              onClick={async () => {
                if (!r.target) return;
                if (r.target.folder) {
                  void client.drivePreference(r.target.id, "open").catch(() => {});
                  visit({ folder: r.target.id });
                  return;
                }
                try {
                  const file = await client.driveFile(r.target.id);
                  open(file.item, [file.item]);
                } catch {
                  resource.reload();
                  commands.setError("The original is unavailable. You can remove this shortcut.");
                }
              }}
            >
              <SymbolIcon name="shortcut" size={15} />
              <span dir="auto">{r.target?.name ?? "Original unavailable"}</span>
            </button>
            <button
              className="files-glyph"
              aria-label={"Remove shortcut " + (r.target?.name ?? "to unavailable item")}
              title="Remove shortcut"
              onClick={async () => {
                if (await commands.act("Removing shortcut", () => client.files({ op: "unlink", id: r.id })))
                  commands.setStatus({ text: "Shortcut removed. The original file is unchanged." });
              }}
            >
              <SymbolIcon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
