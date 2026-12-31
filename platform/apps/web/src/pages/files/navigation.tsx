import { IconAction, RowAction, InlineAction } from "../../components/actions";
import { useState, type ReactNode } from "react";
import type { DriveAt } from "../../client/port";
import type { DriveItem, DriveSpaceChoice, DriveUsageView } from "../../client/types";
import { Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { SymbolIcon, type Glyph } from "./symbol";
import { useOrganizer } from "./organizer";
import { Place } from "./place";
import { StorageButton } from "./storage-meter";
import type { View } from "./browser/model";
import { Tile } from "./browser/tile";
import {OfflineButton} from "./offline";
import type { Destination } from "./browser/model";
import { folderColor, type DisplaySettings } from "./display";
import { GridFormat } from "./tiles";
import { format } from "./formats";
import "./suggestions.css";

export function NavigationToggle() {
  const { settings, openDrawer, save } = useOrganizer();
  return (
    <>
      <IconAction
        className="files-glyph files-wide-toggle"
        type="button"
        title={settings.rail ? "Hide locations" : "Show locations"}
        aria-label={settings.rail ? "Hide locations" : "Show locations"}
        aria-expanded={settings.rail}
        onClick={() => save({ rail: !settings.rail })}
      >
        <SymbolIcon name="nav" />
      </IconAction>
      <IconAction
        className="files-glyph files-drawer-toggle"
        type="button"
        aria-label="Locations"
        aria-haspopup="dialog"
        onClick={() => openDrawer(true)}
      >
        <SymbolIcon name="nav" size={20} />
      </IconAction>
    </>
  );
}

function Tree({ space, parents = [], active }: { space: DriveSpaceChoice; parents?: string[]; active: string | undefined }) {
  const { visit, tick, drag } = useOrganizer();
  const parent = parents.at(-1);
  const canExpand = parents.length < 31;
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
        <RowAction onClick={tree.reload}>Retry</RowAction>
      ) : !tree.data?.items.length ? (
        <span>No folders</span>
      ) : null}
      {tree.data?.items.map((d) => (
        <div key={d.id} className="files-tree-branch">
          {canExpand && (
            <RowAction
              aria-label={(branch === d.id ? "Collapse " : "Expand ") + d.name}
              aria-expanded={branch === d.id}
              onClick={() => expand(branch === d.id ? undefined : d.id)}
            >
              <SymbolIcon name={branch === d.id ? "down" : "right"} size={13} />
            </RowAction>
          )}
          <RowAction
            {...(!d.readOnly && d.space === space && drag.target(
              { folder: d.id, name: d.name, space, parents, limited: !!d.limited },
              canExpand && branch !== d.id ? () => expand(d.id) : undefined,
            ))}
            title={d.name}
            aria-label={"Go to " + d.name}
            aria-current={d.id === active ? "page" : undefined}
            onClick={() => {
              void client.drivePreference(d.id, "open").catch(() => {});
              visit({ space, folder: d.id });
            }}
          >
            <span dir="auto">{d.name}</span>
          </RowAction>
          {branch === d.id && canExpand && <Tree parents={[...parents, d.id]} space={space} active={active} />}
        </div>
      ))}
      {cursor && <RowAction onClick={() => next(undefined)}>First folders</RowAction>}
      {tree.data?.cursor && <RowAction onClick={() => next(tree.data!.cursor)}>More folders</RowAction>}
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
  const { personal, workspace, visit, profile, pending, show, editGroup, spaces, openDrawer, drag } = useOrganizer();
  const [branch, expand] = useState<string>();
  const [teams, setTeams] = useState(false);
  const link = (symbol: Glyph, label: string, to: Destination, active: boolean, aria = label, right?: ReactNode) => (
    <div className="files-nav-line" key={to.collection ?? label} data-current={active}>
      <RowAction
        type="button"
        {...(to.view === "home" && to.space && drag.target(
          { space: to.space, folder: null, name: label, limited: false },
          branch !== to.space ? () => expand(to.space) : undefined,
        ))}
        aria-label={aria}
        title={label}
        aria-current={active && !(to.view === "home" && at.folder) ? "page" : undefined}
        onClick={() => visit(to)}
      >
        <SymbolIcon name={symbol} size={17} />
        <span dir="auto">{label}</span>
      </RowAction>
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
        <RowAction
          aria-label={(branch === key ? "Collapse " : "Expand ") + label}
          aria-expanded={branch === key}
          onClick={() => expand(branch === key ? undefined : key)}
        >
          <SymbolIcon name={branch === key ? "down" : "right"} size={14} />
        </RowAction>,
      )}
      {branch === key && <Tree space={key} active={at.folder} />}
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
              <RowAction onClick={() => setTeams(!teams)} aria-expanded={teams}>
                <SymbolIcon name="people" size={17} />
                <span>Team spaces</span>
                <SymbolIcon name={teams ? "down" : "right"} size={14} />
              </RowAction>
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
          <RowAction type="button" aria-haspopup="dialog" onClick={()=>{openDrawer(false);show("workspaces")}}>
            <SymbolIcon name="people" size={17}/><span>Switch workspace</span>
          </RowAction>
        </div>
      </div>
      <div className="files-nav-groups">
        <div className="files-nav-section">
          <h3>My collections</h3>
          <RowAction
            type="button"
            aria-label="New collection"
            title="New collection"
            onClick={() => {
              openDrawer(false);
              show("addGroup");
            }}
          >
            <SymbolIcon name="add" size={16} />
          </RowAction>
        </div>
        {profile.collections.length === 0 ? (
          <RowAction
            className="files-nav-add"
            onClick={() => {
              openDrawer(false);
              show("addGroup");
            }}
          >
            <SymbolIcon name="collection" size={17} />
            Create collection
          </RowAction>
        ) : (
          profile.collections.map((c) =>
            link(
              "collection",
              c.name,
              { view: "collection", collection: c.id },
              at.collection === c.id,
              c.name,
              <RowAction
                aria-label={"Edit collection " + c.name}
                onClick={() => {
                  openDrawer(false);
                  editGroup(c);
                }}
              >
                ···
              </RowAction>,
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
export function Suggestions({ open, display }: { display: DisplaySettings; open: (item: DriveItem, all: DriveItem[]) => void }) {
  const { visit, rootName, dismiss, inspect, commands, tick, save, settings } = useOrganizer();
  const client = useClient();
  const recentFolders = highlights({ view: "recent", highlights: "folders" }, tick);
  const recentFiles = highlights({ view: "recent", highlights: "files" }, tick);
  const folders = useResource(recentFolders.key, (c) => c.drive(recentFolders.at));
  const files = useResource(recentFiles.key, (c) => c.drive(recentFiles.at));
  const [folded, fold] = useState(false);
  const grid = display.current.layout === "grid";
  const toggle = grid ? "Show Files as a list" : "Show Files as a grid";
  const suggested = files.data?.items.slice(0, 4) ?? [],
    dirs = folders.data?.items.slice(0, 3) ?? [];
  if (!suggested.length && !dirs.length) return null;
  return (
    <section aria-label="Suggestions" className="files-suggestions" data-cards={grid}>
      <div className="files-suggestion-tools">
        <span>Only you see these suggestions</span>
        <InlineAction className="files-link" type="button" onClick={() => save({ suggestions: false })}>
          Hide suggestions
        </InlineAction>
        {!!suggested.length && (
          <IconAction
            type="button"
            className="files-glyph"
            aria-label={toggle}
            title={toggle}
            onClick={() => display.change({ layout: grid ? "list" : "grid" })}
          >
            <SymbolIcon name={grid ? "list" : "grid"} size={17} />
          </IconAction>
        )}
      </div>
      {!!dirs.length && (
        <>
          <div className="files-suggest-title">
            <h3>Recent folders</h3>
            <RowAction onClick={() => visit({ view: "recent" })}>See all recent</RowAction>
          </div>
          <div className="files-suggest-folders">
            {dirs.map((f) => (
              <div key={f.id}>
                <RowAction
                  type="button"
                  onClick={() => {
                    void client.drivePreference(f.id, "open").catch(() => {});
                    visit({ folder: f.id, space: f.space });
                  }}
                >
                  <span style={{ color: folderColor(f) }}>
                    <SymbolIcon name="folder" size={25} />
                  </span>
                  <span>
                    <strong dir="auto">{f.name}</strong>{" "}
                    <small>
                      {f.restrictedParent ? "Shared item" : rootName(f)}
                      {!f.restrictedParent && f.parentName ? " / " + f.parentName : ""}
                    </small>
                  </span>
                </RowAction>
                <IconAction
                  type="button"
                  className="files-glyph"
                  title="Hide suggestion"
                  aria-label={"Hide suggestion " + f.name}
                  onClick={() => void dismiss(f.id)}
                >
                  <SymbolIcon name="close" size={14} />
                </IconAction>
              </div>
            ))}
          </div>
        </>
      )}
      {!!suggested.length && (
        <>
          <div className="files-suggest-title">
            <RowAction className="files-suggest-heading" type="button" aria-expanded={!folded} onClick={() => fold(!folded)}>
              <h3>Continue working</h3>
              <SymbolIcon name={folded ? "right" : "down"} size={14} />
            </RowAction>
            {!dirs.length && <RowAction onClick={() => visit({ view: "recent" })}>See all recent</RowAction>}
          </div>
          {!folded && (
            <div className={grid ? "files-resume-grid" : "files-continue"}>
              {!grid && (
                <div className="files-continue-head">
                  <span>Name</span>
                  <span>Why it appears</span>
                  <span>Location</span>
                </div>
              )}
              {suggested.map((d) => {
                const seen = d.openedAt && d.openedAt >= d.updatedAt;
                const reason =
                  (seen ? "You opened " : "Modified ") +
                  stamp(seen ? d.openedAt! : d.updatedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());
                const actions = (
                  <div className="files-resume-actions">
                    {d.readOnly ? (
                      <RowAction
                        title="Details"
                        data-inspect={d.id}
                        aria-label={"Inspect suggestion " + d.name}
                        onClick={() => inspect(d, true)}
                      >
                        <SymbolIcon name="info" size={16} />
                      </RowAction>
                    ) : (
                      <RowAction title="Share" aria-label={"Share suggestion " + d.name} onClick={() => commands.setSharing(d)}>
                        <SymbolIcon name="person" size={16} />
                      </RowAction>
                    )}
                    <RowAction
                      title="Copy link"
                      aria-label={"Copy link for suggestion " + d.name}
                      onClick={() => commands.run("link", [d], { space: d.space ?? "workspace", folder: d.folder ?? null })}
                    >
                      <SymbolIcon name="link" size={16} />
                    </RowAction>
                    <RowAction title="Hide suggestion" aria-label={"Hide suggestion " + d.name} onClick={() => void dismiss(d.id)}>
                      <SymbolIcon name="close" size={15} />
                    </RowAction>
                  </div>
                );
                const resume = {
                  "data-resume": d.id,
                  "aria-label": "Continue with " + d.name,
                  title: d.name,
                  onClick: () => open(d, suggested),
                };
                if (grid)
                  return (
                    <div key={d.id} className="files-resume-card">
                      <div className="files-resume-card-head">
                        <GridFormat {...format(d)} />
                        {actions}
                      </div>
                      <div className="files-resume-main">
                        <span className="files-emblem" aria-hidden="true">
                          <Tile d={d} key={d.versionId} large iconsOnly={settings.appearance?.iconsOnly} />
                        </span>
                        <RowAction {...resume} type="button" aria-describedby={"resume-reason-" + d.id}>
                          <strong dir="auto">{d.name}</strong>
                        </RowAction>
                        <span id={"resume-reason-" + d.id} className="files-reason">{reason}</span>
                      </div>
                      <Place d={d} full />
                    </div>
                  );
                return (
                  <div className="files-continue-row" key={d.id}>
                    <div className="files-resume">
                      <Tile d={d} iconsOnly={settings.appearance?.iconsOnly} />
                      <span>
                        <RowAction {...resume} type="button">
                          <strong dir="auto">{d.name}</strong>
                        </RowAction>
                        <small>{reason}</small>
                      </span>
                    </div>
                    <span className="files-reason">{reason}</span>
                    <Place d={d} full />
                    {actions}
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
