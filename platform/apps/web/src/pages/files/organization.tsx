import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState } from "react";
import type { FilesProfile, FilesSettings } from "@admetos/contracts";
import type { DriveItem, DriveSpaceChoice } from "../../client/types";
import {useRecordsPage} from "./record-queue";
import {useTaskList} from "./work-items";
import { useClient, useResource } from "../../lib/data";
import { useViewChoices } from "../../components/file-preferences";
import { useFileDrag } from "./file-drag";
import { WorkspaceChooser } from "./workspaces";
import { useShell } from "../../shell";
import { Button, Modal } from "../../components/ui";
import type { Destination } from "../drive";
import Devices from "./devices";
import { AppearanceDialog } from "./appearance";
import { TeamRoles } from "./library-roles";
import { ClassificationReview } from "./assist";
import type { Commands } from "./commands";
import { failed, focusRow, spaceOptions } from "./actions";
import { SymbolIcon } from "./symbol";
import { appName } from "../../lib/format";

const Preservation=lazy(()=>import("./preservation"));
const AccountCopies=lazy(()=>import("./account-copies"));
const Desktop=lazy(()=>import("./desktop"));
const FolderSync=lazy(()=>import("./sync"));
const defaultProfile: FilesProfile = {
  settings: { start: "overview", density: "comfortable", rail: true, suggestions: true },
  collections: [],
  labels: [],
};
type Panel = "appearance" | "labelWatch" | "workspaces" | "preservation" | "devices" | "teamRoles" | "classification" | "dataRules" | "exits" | "accessReview" | "policy" | "options" | "keys" | "addGroup" | "manageLabels";
type Selection = { action: "collect" | "label"; items: DriveItem[] };
export function useOrganization(go: (to: Destination) => void, commands: Commands, tick: number) {
  const drag = useFileDrag(commands, tick);
  const client = useClient(),
    { viewer } = useShell();
  const personal = viewer?.workspace.personal ?? true;
  const workspace = viewer?.workspace.name ?? "Workspace";
  const manager = viewer?.workspace.role === "owner" || viewer?.workspace.role === "admin";
  const members = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const spaces = spaceOptions(members.data ?? null, viewer?.person.id);
  const { settings: preferences } = useViewChoices();
  const source = useResource("files:profile", (c) => preferences.load(() => c.files({ op: "profile" })));
  const inbox = useResource("files:inbox", (c) => c.files({ op: "inbox" }),"fresh");
  const policy = useResource("files:policy", (c) => c.files({ op: "policy" }));
  const [teamMove,transfer]=useState<DriveItem>();
  const destinations=(members.data?.teams??[]).filter(t=>manager||spaces.some(s=>s.value==="team:"+t.id)).sort((a,b)=>a.name.localeCompare(b.name));
  const canTransfer=(d:DriveItem)=>!!destinations.length&&!personal&&!d.readOnly&&!d.sharedSpace&&d.space==="private"&&!d.trashedAt&&!d.limited;
  const [handoff,offer]=useState<string>();
  const handoffs=useResource("files:handoffs",c=>personal?Promise.resolve(null):c.files({op:"handoffs"}),"fresh");
  const approvals = useResource("files:approval-count", (c) =>
    personal ? Promise.resolve(null) : c.files({ op: "approvalQueue", view: "mine" }),
  "fresh");
  const awaiting = approvals.error ? 0 : (approvals.data?.items.length ?? 0);
  const records=useRecordsPage();
  const assignments=useTaskList();
  const pending =
    assignments.count+records.count+(handoffs.data?.incoming??0)+awaiting +
    (inbox.data?.incoming.filter((a) => a.state === "pending").length ?? 0) +
    (inbox.data?.requests.length ?? 0) +
    (inbox.data?.notices.length ?? 0) +
    (inbox.data?.conversations.filter((c) => c.unread > 0).length ?? 0);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) {
        inbox.reload();
        approvals.reload();
        handoffs.reload();
        policy.reload();
      }
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("files:refresh-activity", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("files:refresh-activity", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [inbox.reload, policy.reload, approvals.reload,handoffs.reload]);
  useEffect(() => {
    if (tick){ approvals.reload();handoffs.reload() }
  }, [tick, approvals.reload,handoffs.reload]);
  const profile = source.data ?? defaultProfile;
  const [panel, show] = useState<Panel>();
  const [copySource,accountCopies]=useState<DriveItem|null>();
  const [desktop,showDesktop]=useState<{root:string;name:string}|null>();
  const [syncRoot,syncFolder]=useState<{root:string;name:string;space:DriveSpaceChoice}>();
  const [selection, select] = useState<Selection>();
  const [details, setDetails] = useState<DriveItem>();
  const [neighbors,order]=useState<DriveItem[]>([]);
  const [inspectorTab,showInspectorTab]=useState<"details"|"activity"|"preview">("details");
  const [sidePreview,side]=useState<""|"preview"|"previous"|"next">("");
  const fromSuggestion = useRef(false);
  const inspect = (item?: DriveItem, suggested = false, files?:DriveItem[], mode:typeof sidePreview="") => {
    fromSuggestion.current = suggested;
    order(files??[]);
    side(mode);
    showInspectorTab(mode?"preview":"details");
    setDetails(item);
  };
  const [drawer, openDrawer] = useState(false);
  const [group, editGroup] = useState<{ id: string; name: string }>();
  const [optimistic, setOptimistic] = useState<FilesSettings>();
  const settings = optimistic ?? source.data?.settings ?? preferences.current ?? defaultProfile.settings;
  const save = (change: Partial<FilesSettings>) => {
    const next = { ...settings, ...change };
    setOptimistic(next);
    void preferences.save(() => client.files({ op: "profile", settings: next })).then(source.set, (err: unknown) => {
      commands.setError(failed(err, "Saving preferences"));
      setOptimistic((s) => (s === next ? undefined : s));
    });
  };
  const visit = (to: Destination) => {
    openDrawer(false);
    inspect(undefined);
    go(to);
  };
  const spaceName = (space?: DriveSpaceChoice) =>
    space === "workspace"
      ? personal
        ? "My files"
        : workspace
      : space === "private"
        ? "Only me"
        : (spaces.find((s) => s.value === space)?.label ?? destinations.find(t=>"team:"+t.id===space)?.name ?? "Team files");
  const rootName = (d: DriveItem) => (d.sharedSpace ? "Shared with me" : d.space ? spaceName(d.space) : appName(d.app));
  const locate = (d: DriveItem) =>
    d.restrictedParent
      ? undefined
      : d.folder
        ? visit({ folder: d.folder, space: d.space })
        : visit(d.sharedSpace ? { view: "shared" } : d.space ? { space: d.space } : { view: "apps" });
  const dismiss = async (id: string | null) => {
    const done = await commands.act("Updating suggestions", () => client.files({ op: "dismiss", id }));
    if (done) commands.setStatus({ text: id ? "Hidden until you reopen it or it changes." : "Suggestions restored." });
  };
  const update = async (verb: string, work: () => Promise<unknown>, message: string) => {
    const ok = await commands.act(verb, work);
    if (ok) {
      source.reload();
      commands.setStatus({ text: message });
    }
    return ok;
  };
  const closeDetails = () => {
    if (details) focusRow(details.id, 2, fromSuggestion.current ? "inspect" : undefined);
    inspect(undefined);
  };
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        document.querySelector("dialog[open],[role=menu]") ||
        (e.target as Element)?.closest("input:not([type=checkbox]),select,textarea,[contenteditable=true]")
      )
        return;
      if (e.key === "?" || (e.key === "/" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        show("keys");
      }
      if (e.key === "Escape" && details) {
        e.preventDefault();
        closeDetails();
      }
      if (e.key.toLowerCase() === "j" && e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        document.querySelector<HTMLElement>(".files-name-cell[tabindex='0'],.files-empty h2")?.focus();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [details?.id]);
  return {
    records,assignments,inbox,handoffs,handoff,offer,
    teamMove,transfer,destinations,canTransfer,
    awaiting,
    policy,
    pending,
    manager,
    hasTeams:!!members.data?.teams.length,
    members,
    personal,
    workspace,
    workspaceId: viewer?.workspace.id,
    spaces,
    profile,
    canSuggest: !!source.data && settings.suggestions,
    iconsOnly: !source.data || !!settings.appearance?.iconsOnly,
    settingsLoaded: source.status !== "loading",
    ready: source.status !== "loading" && policy.status !== "loading",
    settings,
    save,
    select,
    selection,
    show,
    panel,
    desktop,showDesktop,syncRoot,syncFolder,accountCopies,copySource,
    inspect,neighbors,sidePreview,inspectorTab,showInspectorTab,
    details,
    drawer,
    openDrawer,
    group,
    editGroup,
    visit,
    spaceName,
    rootName,
    locate,
    dismiss,
    update,
    closeDetails,
    commands,
    drag,
    tick,
    reload: source.reload,
  };
}
export type Organization = ReturnType<typeof useOrganization>;
export const Organizer = createContext<Organization | null>(null);
export function useOrganizer() {
  const value = useContext(Organizer);
  if (!value) throw new Error("Missing Files context");
  return value;
}

export function Place({ d,inRow,full }: { d: DriveItem;inRow?:boolean;full?:boolean }) {
  const { rootName, locate } = useOrganizer();
  const text = d.restrictedParent ? "Shared item" : (d.parentName ?? rootName(d));
  const label = d.parentName && !d.restrictedParent ? rootName(d) + " / " + d.parentName : text;
  return (
    <button
      type="button"
      title={label}
      tabIndex={inRow?-1:undefined}
      aria-label={"Show location of " + d.name + " in " + label}
      className="files-place"
      disabled={!!d.restrictedParent}
      onClick={() => locate(d)}
    >
      <SymbolIcon
        name={d.restrictedParent ? "lock" : d.parentName ? "folder" : d.space === "private" ? "lock" : d.sharedSpace ? "people" : "folder"}
        size={14}
      />
      <span dir="auto">{full ? label : text}</span>
    </button>
  );
}

const shortcuts = [
  ["/", "Search in Files"],
  ["Alt + J", "Jump to results"],
  ["↑  ↓  ←  →", "Move through items"],
  ["Type a name", "Jump to a match"],
  ["Enter", "Open selected item"],
  ["Space", "Toggle selection"],
  ["Shift + arrows", "Select a range"],
  ["Alt + Enter", "Inspect without opening"],
  ["Alt + P", "Preview beside the file list"],
  ["Ctrl / ⌘ + A", "Select items or review all pages"],
  ["Ctrl / ⌘ + C / X", "Copy or cut files"],
  ["Ctrl / ⌘ + V", "Paste into this folder or review files and screenshots from your device"],
  ["Ctrl / ⌘ + Shift + V", "Paste as a personal shortcut"],
  ["F2", "Rename"],
  ["Shift + F10", "Open the actions menu"],
  ["Delete", "Move to trash"],
  ["Esc", "Close preview or details"],
  ["?", "Keyboard shortcuts"],
];
export function OrganizationDialogs({ current }: { current?: string }) {
  const { panel, show, selection, select, group, editGroup, settings, save, personal, workspace, dismiss, manager,commands,desktop,showDesktop,syncRoot,syncFolder,accountCopies,copySource } = useOrganizer();
  const close = () => {
    show(undefined);
    editGroup(undefined);
    select(undefined);
  };
  return (
    <>
      {panel === "appearance" && <AppearanceDialog settings={settings} save={save} workspace={workspace} close={close}/>}
      {panel === "workspaces" && <WorkspaceChooser close={close}/>}
      {panel === "keys" && (
        <Modal open title="Keyboard shortcuts" onClose={close}>
          <dl className="files-key-guide">
            {shortcuts.map(([key, action]) => (
              <div key={key}>
                <dt>{action}</dt>
                <dd>
                  <kbd>{key}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
      {panel === "options" && (
        <Modal open title="Files preferences" onClose={close}>
          <div className="files-form-stack">
            <label>
              When I open Files
              <select
                aria-label="When I open Files"
                value={settings.start}
                onChange={(e) => save({ start: e.target.value as FilesSettings["start"] })}
              >
                <option value="overview">Home</option>
                <option value="workspace">{personal ? "My files" : workspace + " workspace"}</option>
                {!personal && <option value="private">Only me</option>}
                <option value="starred">Starred</option>
                <option value="shared">Shared with me</option>
                <option value="recent">Recent</option>
              </select>
            </label>
            <label>
              List spacing
              <select value={settings.density} onChange={(e) => save({ density: e.target.value as FilesSettings["density"] })}>
                <option value="compact">Compact</option>
                <option value="comfortable">Comfortable</option>
                <option value="spacious">Spacious</option>
              </select>
            </label>
            <button className="files-link" type="button" onClick={()=>show("appearance")}>View options</button>
            <label>
              <input type="checkbox" checked={settings.suggestions} onChange={(e) => save({ suggestions: e.target.checked })} /> Show suggestions
              on Home
            </label>
            <label>
              <input type="checkbox" checked={settings.rail} onChange={(e) => save({ rail: e.target.checked })} /> Show locations on larger
              screens
            </label>
            <button
              className="files-link"
              onClick={() => {
                void dismiss(null);
                close();
              }}
            >
              Restore hidden suggestions
            </button>
            {manager && (
              <button className="files-link" onClick={() => show("manageLabels")}>
                Manage workspace labels
              </button>
            )}
            <button className="files-link" onClick={()=>{close();accountCopies(null)}}>Account copies</button>
            <button className="files-link" onClick={()=>show("devices")}>Devices and transfers</button>
            {!personal&&<button className="files-link" onClick={()=>show("teamRoles")}>Team library roles</button>}
            <p>Saved for your account in {workspace}. Files uses the Admetos appearance setting.</p>
            <div className="files-form-footer">
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {(group || panel === "addGroup") && <CollectionForm close={close} current={current} />}
      {panel==="preservation"&&manager&&!personal&&<Suspense fallback={<p role="status">Loading preservation…</p>}><Preservation close={close} refresh={commands.refresh}/></Suspense>}
      {panel==="devices"&&<Devices close={close} desktop={()=>{close();showDesktop(null)}} refresh={commands.refresh}/>}
      {desktop!==undefined&&<Suspense fallback={<p role="status">Opening desktop connections…</p>}><Desktop folder={desktop} close={()=>showDesktop(undefined)}/></Suspense>}
      {copySource!==undefined&&<Suspense fallback={<p role="status">Opening account copies…</p>}><AccountCopies file={copySource} close={()=>accountCopies(undefined)} refresh={commands.refresh} devices={()=>{accountCopies(undefined);show("devices")}}/></Suspense>}
      {syncRoot&&<Suspense fallback={<p role="status">Opening folder sync…</p>}><FolderSync {...syncRoot} close={()=>syncFolder(undefined)} refresh={commands.refresh} recover={commands.showRestore}/></Suspense>}
      {panel === "teamRoles"&&!personal&&<TeamRoles close={close} refresh={commands.refresh}/>}
      {panel === "classification" && manager && <ClassificationReview close={close} />}
      {panel === "manageLabels" && manager && <LabelForm close={close} />}
      {selection && <OrganizeSelection selection={selection} close={close} />}
    </>
  );
}
function CollectionForm({ close, current }: { close: () => void; current?: string }) {
  const { group, visit, reload } = useOrganizer();
  const [name, set] = useState(group?.name ?? "");
  const [remove, confirm] = useState(false);
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const client = useClient();
  return (
    <Modal open title={remove ? "Delete collection?" : group ? "Edit collection" : "New collection"} onClose={close}>
      <form
        className="files-form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || (!remove && !name.trim())) return;
          wait(true);
          try {
            const result = await client.files({ op: "collection", id: group?.id, name: remove ? null : name.trim() });
            reload();
            close();
            if (remove && current === group?.id) visit({ overview: true, space: "workspace" });
            if (!group) visit({ collection: result.id, view: "collection" });
          } catch (err) {
            report(failed(err, "Saving the collection"));
            wait(false);
          }
        }}
      >
        {remove ? (
          <p>This removes your collection “{group?.name}”. All original files and folders stay where they are.</p>
        ) : (
          <>
            <label>
              Name
              <input type="text" autoFocus required maxLength={80} value={name} onChange={(e) => set(e.target.value)} />
            </label>
            <p>Only you can see this collection. Adding items here keeps their location and sharing permissions.</p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          {group && !remove && (
            <Button type="button" variant="ghost" onClick={() => confirm(true)}>
              Delete collection
            </Button>
          )}
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" loading={busy} disabled={!remove && !name.trim()}>
            {remove ? "Delete" : group ? "Save" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
function LabelForm({ close }: { close: () => void }) {
  const { profile, reload, show } = useOrganizer();
  const [name, set] = useState(""),
    [values, choices] = useState("");
  const [remove, confirm] = useState("");
  const [error, report] = useState("");
  const client = useClient();
  return (
    <Modal open title="Workspace labels" onClose={close}>
      <form
        className="files-form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await client.files({
              op: "defineLabel",
              name,
              choices: values
                .split("\n")
                .map((v) => v.trim())
                .filter(Boolean),
            });
            reload();
            set("");
            choices("");
            report("");
          } catch (err) {
            report(failed(err, "Creating a label"));
          }
        }}
      >
        <p>Everyone in this workspace can see the labels. Editors can apply one value per label to items they can edit.</p>
        <button type="button" className="files-link" onClick={()=>show("classification")}>Review label requests</button>
        {profile.labels.map((label) => (
          <div className="files-label-line" key={label.id}>
            <div>
              <b>{label.name}</b>
              <p>{label.choices.join(", ")}</p>
            </div>
            {remove === label.id ? (
              <>
                <p>Remove this label from every item?</p>
                <Button type="button" onClick={() => confirm("")}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={async () => {
                    try {
                      await client.files({ op: "deleteLabel", id: label.id });
                      reload();
                      confirm("");
                    } catch (err) {
                      report(failed(err, "Removing the label"));
                    }
                  }}
                >
                  Remove
                </Button>
              </>
            ) : (
              <Button type="button" onClick={() => confirm(label.id)}>
                Delete
              </Button>
            )}
          </div>
        ))}
        <label>
          Label name
          <input type="text" maxLength={60} placeholder="Status" required value={name} onChange={(e) => set(e.target.value)} />
        </label>
        <label>
          Allowed values, one per line
          <textarea rows={4} required placeholder={"Draft\nIn review\nApproved"} value={values} onChange={(e) => choices(e.target.value)} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          <Button type="button" onClick={close}>
            Done
          </Button>
          <Button variant="primary" type="submit">
            Create label
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export async function forGroups<T>(items: T[], work: (chunk: T[]) => Promise<unknown>, size = 100) {
  for (let i = 0; i < items.length; i += size) await work(items.slice(i, i + size));
}

function OrganizeSelection({ selection, close }: { selection: Selection; close: () => void }) {
  const { items, action } = selection;
  const { profile, reload, commands } = useOrganizer();
  const collecting = action === "collect";
  const client = useClient();
  const [id, setId] = useState(collecting ? (profile.collections[0]?.id ?? "") : (profile.labels[0]?.id ?? ""));
  const [name, setName] = useState(""),
    [value, setValue] = useState("");
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const label = profile.labels.find((l) => l.id === id);
  return (
    <Modal open title={collecting ? "Add to collection" : "Apply label"} onClose={close}>
      <form
        className="files-form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          wait(true);
          let completed = 0,
            skipped = 0;
          try {
            let target = id;
            if (collecting && !id) {
              target = (await client.files({ op: "collection", name })).id;
              setId(target);
              reload();
            }
            await forGroups(items, async (group) => {
              const ids = group.map((i) => i.id);
              if (collecting) await client.files({ op: "bookmark", location: target, ids });
              else skipped += (await client.files({ op: "label", id: target, ids, value: value || null })).skipped.length;
              completed += ids.length;
            });
            commands.setStatus({
              text:
                (collecting ? "Added to collection" : "Label updated") +
                " · " +
                (completed - skipped) +
                " item" +
                (completed - skipped === 1 ? "" : "s") +
                (skipped ? " · " + skipped + " skipped (no edit access)" : ""),
            });
            commands.refresh();
            reload();
            close();
          } catch (err) {
            report((completed ? completed + " processed. " : "") + failed(err, "Updating items"));
            wait(false);
            commands.refresh();
          }
        }}
      >
        <p>{items.length === 1 ? <b dir="auto">{items[0]?.name}</b> : items.length + " items"}</p>
        {collecting ? (
          <>
            <label>
              Collection
              <select aria-label="Collection" value={id} onChange={(e) => setId(e.target.value)}>
                {profile.collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="">New collection…</option>
              </select>
            </label>
            {!id && (
              <label>
                Collection name
                <input type="text" autoFocus required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            <p>The originals stay in place. Your collections are personal.</p>
          </>
        ) : (
          <>
            <label>
              Label
              <select
                aria-label="Label"
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setValue("");
                }}
              >
                {profile.labels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Value
              <select aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">Remove label</option>
                {label?.choices.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <p>Everyone with access will see this change. View-only items will be skipped.</p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {collecting ? "Add" : "Apply"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
