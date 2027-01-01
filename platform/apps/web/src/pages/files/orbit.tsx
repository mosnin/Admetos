import { useEffect, useId, useState, type MouseEvent, type ReactNode } from "react";
import {
  Archive, Book, Bookmark, Clock, Cloud, CommandMenu, ContextMenu, Database, Dialog, File, FilesScreen, Folder,
  FolderScreen, Grid2x2, House, Inbox, Plus, Search, Settings, Star, TextField, Trash, Upload, Users,
  WorkspaceButton, WorkspaceShell, type AppShellProps, type FileItem, type WorkspaceFolder,
} from "../../../.apollo/build/controls";
import type { DriveAt } from "../../client/port";
import type { DriveItem, DrivePlace, DriveSpaceChoice, DriveUsageView, Viewer } from "../../client/types";
import type { MenuItem } from "../../components/data";
import { useClient, useResource } from "../../lib/data";
import { droppedFiles, sourceFiles } from "../../lib/file-drop";
import { relative } from "../../lib/format";
import { displayBytes } from "../../lib/file-format";
import { signOut } from "../../shell";
import { freshFolderName, validName } from "./actions/naming";
import type { Commands } from "./actions/use-commands";
import type { Destination, View } from "./browser/model";
import { newDraft, type Draft } from "./draft";
import type { useIntake } from "./intake";
import { useOfflinePanel } from "./offline";
import { useOrganizer } from "./organizer";
import { starters } from "./starters";
import Templates from "./templates";
import { format } from "./formats";
import { allowed } from "./team-rights";
import { collectPages } from "./paging";

interface LibraryProps {
  viewer: Viewer;
  overview: boolean;
  inbox: boolean;
  picker: boolean;
  at: DriveAt;
  view: View;
  space: DriveSpaceChoice;
  usage?: DriveUsageView;
  commands: Commands;
  settings: MenuItem[];
  tick: number;
  go: (to: Destination) => void;
  search: (query: string) => void;
  open: (item: DriveItem, items: DriveItem[]) => void;
  draft: (draft: Draft, target: DrivePlace) => void;
  uploads: ReturnType<typeof useIntake>["uploads"];
  children: ReactNode;
}

function fileType(name: string): FileItem["type"] {
  if (/\.(xlsx?|ods|csv|tsv|numbers)$/i.test(name)) return "XLS";
  return /\.pdf$/i.test(name) ? "PDF" : "DOC";
}

const templates = starters.map(({ name, source }) => ({ name, type: fileType(source.name), owner: "Admetos", shared: true }));

// Orbit owns the entire screen. The product supplies data and performs the
// authenticated operations for actions that only update the example's local state.
export function OrbitFiles({
  viewer, overview, inbox, picker, view, at, space, tick, usage, commands, settings, uploads, go, open, search, draft, children,
}: LibraryProps) {
  const client = useClient();
  const org = useOrganizer();
  const offline = useOfflinePanel();
  const { workspace, person } = viewer;
  const upload = useId();
  const pickFiles = () => document.getElementById(upload)?.click();
  const [modal, show] = useState<"new" | "rename" | "templates" | "settings" | "search" | "create" | "help">();
  const [renaming, rename] = useState<DriveItem>();
  const [name, setName] = useState("");
  const close = () => show(undefined);
  const folderView = !picker && !inbox && view === "home" && !!at.folder;
  const primary = !picker && (overview || folderView);
  const listing = useResource(
    `orbit:${workspace.id}:${primary ? at.folder ?? space : "library"}:${tick}`,
    async (c) => {
      if (!primary) return null;
      const result = at.folder ? await c.drive({folder:at.folder})
        : (await collectPages(c, {space,browse:{sort:"name",ascending:true,filters:{type:"folder"}}})).data;
      const folders = result.items.filter((entry) => entry.kind === "folder");
      const cards: WorkspaceFolder[] = [];
      if (overview) {
        for (let i = 0; i < folders.length; i += 4) {
          const batch = folders.slice(i, i + 4).map(async (entry): Promise<WorkspaceFolder> => {
            const [contents, grants] = await Promise.all([
              c.drive({folder: entry.id}),
              entry.sharedSpace || (!workspace.personal && space !== "private")
                ? Promise.resolve(true)
                : c.driveFolderShares(entry.id).then((items) => items.length > 0),
            ]);
            return {
              name: entry.name,
              access: grants ? "Shared" : "Private",
              files: contents.items.filter((item) => item.kind !== "folder").map(({ name }) => ({ name, type: fileType(name) })),
            };
          });
          cards.push(...await Promise.all(batch));
        }
      }
      return { result, cards, folders };
    },
    "fresh",
  );
  const data = listing.data;
  const current = data?.result.folder?.current;
  const parent = data?.result.folder;
  const items = data?.result.items.filter((item) => item.kind !== "folder") ?? [];
  // Apollo's Folder cards represent three document types. Its DataTable handles
  // mixed media, subfolders, paging and read-only locations without false labels.
  const documentFolder = folderView && !!current && data?.result.writable !== false
    && !data?.result.cursor && !data?.folders.length
    && items.every((item) => ["document","sheet","pdf"].includes(format(item).kind))
    && items.length === new Set(items.map((item) => item.name)).size;
  const screen = primary && !listing.error && (overview || documentFolder || listing.status === "loading");
  const here: DrivePlace = { space: parent?.space ?? space, folder: at.folder ?? null };
  const ownSpace = workspace.personal ? "workspace" : "private";
  const home = workspace.personal ? "My files" : "Only me";
  const library = () => go({ space: ownSpace });
  const connected = () => settings.find((item) => item.label === "Connected apps")?.onSelect?.();
  const makeFolder = () => {
    setName(freshFolderName(data?.result.items ?? []));
    show("new");
  };
  const startRename = (item: DriveItem) => {
    rename(item);
    setName(item.name);
    show("rename");
  };
  const saveName = async () => {
    const value = name.trim();
    if (commands.busy || !validName(value)) return;
    if (modal === "rename" && renaming) {
      if (await commands.act("Renaming", () => client.driveRename(renaming.id, value))) close();
      return;
    }
    if (modal === "new" && await commands.act("Creating the folder", () =>
      client.driveNewFolder({ name: value, parent: here.folder, ...(here.folder ? {} : {space}) }))) close();
  };
  const fileSearch = () => show("search");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      fileSearch();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const active: Partial<Record<View, string>> = {
    home: space === "workspace" && !workspace.personal ? "Workspace files" : home,
    apps: "App files", recent: "Recent", starred: "Starred", trash: "Trash",
    shared: "Shared with me", storage: "Storage", search: "Search files",
  };
  const openDashboard = () => window.location.assign("/dashboard");
  const actions = new Map<string, () => void>([
    ["Admetos", openDashboard], ["Members", () => window.location.assign("/dashboard/workspaces")],
    ["Profile", () => window.location.assign("/account")],
    ["Billing", () => go({view:"storage"})], ["Analytics", () => go({view:"storage"})],
    ["New chat", () => window.location.assign("/dashboard/work?fileWork=open")],
    ["Folders", () => go({overview:true})], [home, library], ["Workspace files", () => go({space:"workspace"})],
    ["New project", makeFolder], ["New folder", makeFolder], ["New", () => show("create")],
    ["Upload files", pickFiles], ["Search files", fileSearch],
    ["Files settings", () => show("settings")], ["Integrations", connected], ["Connected apps", connected],
    ["Recent", () => go({view:"recent"})], ["Inbox", () => go({inbox:true})],
    ["Starred", () => go({view:"starred"})], ["App files", () => go({view:"apps"})],
    ["Shared with me", () => go({view:"shared"})], ["Trash", () => go({view:"trash"})],
    ["Storage", () => go({view:"storage"})], ["Offline", () => offline?.open()],
    ["Switch workspace", () => org.show("workspaces")],
    ["Manage folder", () => go({folder: at.folder, space, manage:true})],
    ["File tools", () => go({folder:at.folder,space, manage:true})], ["Log out", signOut],
  ]);
  const teams = org.spaces.slice(2).map((team) => {
    const label = `Team · ${team.label}`;
    actions.set(label, () => go({space:team.value}));
    return {label, icon:Users};
  });
  const collections = org.profile.collections.map((collection) => {
    const label = `Collection · ${collection.name}`;
    actions.set(label, () => go({view:"collection",collection:collection.id}));
    return {label, icon:Bookmark};
  });
  const navigation = [
    {label:"New", icon:Plus}, {label:"Upload files", icon:Upload},
    {label:"Folders", icon:Folder}, {label:home, icon:File},
    ...(!workspace.personal ? [{label:"Workspace files", icon:Users}] : []),
    ...(documentFolder ? [{label:"Manage folder", icon:Settings}] : []),
  ];
  const groups = [
    ...(folderView && data?.folders.length ? [{ label: "Subfolders", items:data.folders.map((folder) => ({label:folder.name, icon:Folder})) }] : []),
    ...(teams.length ? [{label:"Teams", items:teams}] : []),
    ...(collections.length ? [{label:"Collections", items:collections}] : []),
    {label:"Library", items:[
      {label:"Recent", icon:Clock}, {label:"Starred", icon:Star}, {label:"Shared with me", icon:Users},
      {label:"Inbox", icon:Inbox, count:org.pending || undefined}, {label:"App files", icon:Grid2x2}, {label:"Offline", icon:Archive},
      {label:"Trash", icon:Trash}, {label:"File tools", icon:Bookmark},
    ]},
    {label:usage ? `${displayBytes(usage.bytes)} of ${displayBytes(usage.quota)}` : "Account",items:[
      {label:"Storage", icon:Database}, {label:"Connected apps", icon:Cloud},
      {label:"Files settings", icon:Settings}, {label:"Admetos", icon:House},
    ]},
  ];
  const shell = {
    workspace: workspace.name, workspaceMeta: workspace.personal ? "Personal" : workspace.role, user: person,
    sideCards: false, nav: navigation, projects: [], groups,
    onNavigate: (label: string) => {
      const action = actions.get(label);
      if (action) return action();
      const folder = data?.folders.find((item) => item.name === label);
      if (folder) go({folder:folder.id, space:folder.space ?? space});
    },
  } satisfies Omit<AppShellProps, "children">;

  function remove(item: DriveItem) {
    commands.run("trash",[item],here);
    if (item.id === current?.id) go({overview:true});
  }

  const cardMenu = (el:HTMLElement) => {
    if (!screen) return [];
    const card = el.closest<HTMLElement>(".ui-as-template, .ui-as-folder-card");
    if (!card) return [];
    const entry = card.matches(".ui-as-folder-card")
      ? data?.folders.find((folder) => folder.name === card.querySelector("b")?.title)
      : items.find((file) => file.name === card.title);
    if (!entry) return [];
    return [
      {label: entry.kind === "folder" ? "Open folder" : "Open file", onSelect: () => card.click()},
      ...(allowed(entry,"share") ? [{label:"Share",onSelect:()=>commands.setSharing(entry)}] : []),
      {label:"Copy link",onSelect:()=>commands.run("link",[entry],here)},
      {label:entry.starred ? "Remove from starred" : "Add to starred",onSelect:()=>commands.run(entry.starred ? "unstar" : "star",[entry],here)},
      ...(allowed(entry,"arrange") ? [
        {label:"Rename",onSelect:()=>startRename(entry)},
        {label:"Move to…",onSelect:()=>commands.run("move",[entry],here)},
      ] : []),
      ...(allowed(entry,"remove") ? [{label:"Move to trash",danger:true,onSelect:()=>remove(entry)}] : []),
    ];
  };

  function capture(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement>("button, [role=menuitem], a");
    if (!el) return;
    const label = el.textContent?.trim() ?? "";
    const menuItem = el.matches(".ui-as-menu__item, .ui-dmc__item");
    function run(action: () => void) {
      event.preventDefault();
      event.stopPropagation();
      if (el?.matches(".ui-dmc__item")) el.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
      action();
    }
    if (el.matches(".ui-as-side__search")) return run(fileSearch);
    if (el.matches('a[href="#learn-more"]')) return run(() => show("help"));
    if (el.matches(".ui-as-folder-card")) {
      const selected = el.querySelector("b")?.title;
      const folder = data?.folders.find((item) => item.name === selected);
      if (folder) return run(() => go({folder: folder.id, space: folder.space ?? space}));
    }
    if (el.matches(".ui-as-template")) {
      if (overview) {
        const template = starters.find((item) => item.name === el.title);
        if (template) run(() => draft(structuredClone(template.source), here));
      } else {
        const file = items.find((item) => item.name === el.title);
        if (file) run(() => open(file, items));
      }
      return;
    }
    if (el.closest(".ui-as-page") && overview) {
      if (label === "Create folder" || label === "New folder") return run(makeFolder);
      if (label === "Add template" || label === "New template") return run(() => show("templates"));
    }
    if (menuItem) {
      if (label === "Log out") return run(signOut);
      if (label === "Personal" || label === "Create workspace" || label === "PersonalFree") return run(() => org.show("workspaces"));
      if (["Documentation", "Changelog", "Help & feedback", "Download apps"].includes(label)) return run(() => show("help"));
    }
    if (!documentFolder || !screen) return;
    if (el.closest(".ui-as-folder-head") && label === "Share" && current) return run(() => commands.setSharing(current));
    if (!menuItem || !current) return;
    if (label === "Rename") return run(() => startRename(current));
    if (label === "Copy link") return run(() => commands.run("link", [current], here));
    if (label === "Delete folder") return run(() => remove(current));
  }

  const folderName = parent?.name ?? "Files";
  const cards = data?.cards ?? [];
  const create = [
    {label:"New folder",onSelect:makeFolder}, {label:"Upload files", onSelect:pickFiles},
    {label:"Document · Word",onSelect:() => draft({...newDraft("text"),name:"Untitled.docx",writer:{kind:"blank"}},here)},
    {label:"Workbook · Excel",onSelect:() => draft({...newDraft("table"),name:"Untitled.xlsx",book:{kind:"blank"}},here)},
    {label:"Presentation · PowerPoint",onSelect:() => draft({...newDraft("text"),name:"Untitled.pptx",deck:{kind:"blank"}},here)},
    {label:"Document · Markdown",onSelect:() => draft(newDraft("markdown"), here)},
    {label:"Spreadsheet · CSV",onSelect:() => draft(newDraft("table"), here)},
    {label:"Code snippet",onSelect:() => draft(newDraft("code"), here)},
    {label:"Text file",onSelect:() => draft(newDraft("text"), here)},
    {label:"Templates",onSelect:() => show("templates")},
    {label:"More file tools",onSelect:() => go({folder:at.folder,space,manage:true})},
  ];
  const menu = modal === "create" ? create : settings;
  const title = modal === "search" ? "Search files" : modal === "create" ? "New" : "Files settings";
  return (
    <>
      <ContextMenu items={cardMenu} aria-label="File actions" disabled={!screen}>
      <div className="contents" onClickCapture={capture}
        onKeyDownCapture={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          if (!(event.target instanceof HTMLElement) || !event.target.matches(".ui-dmc__item")) return;
          if (!["Rename","Copy link","Delete folder","Log out","PersonalFree","Create workspace"].includes(event.target.textContent?.trim() ?? "")) return;
          event.preventDefault();
          event.stopPropagation();
          event.target.click();
        }}
        onChangeCapture={(event) => {
          const el = event.target;
          if (!folderView || !(el instanceof HTMLInputElement) || el.type !== "file" || !el.closest(".ui-as-folder-head")) return;
          event.stopPropagation();
          if (el.files?.length) uploads.add(sourceFiles(Array.from(el.files)), here);
          el.value = "";
        }}
        onDragOver={(event) => {if (screen && event.dataTransfer.types.includes("Files")) event.preventDefault();}}
        onDrop={(event) => {
          if (!screen || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          void droppedFiles(event.dataTransfer).then((entries) => uploads.drop(entries, here)).catch(() => commands.setError("Couldn’t read those files."));
        }}>
        {screen ? overview ? (
          <FilesScreen key={JSON.stringify(cards)} {...shell} loading={listing.status === "loading"} folders={cards} templates={templates} />
        ) : (
          <FolderScreen {...shell} key={at.folder} folder={folderName} loading={listing.status === "loading"}
            folders={[{ name:folderName, files:items.map(({name, updatedAt}) => ({name, type:fileType(name), edited:relative(updatedAt)})) }]} />
        ) : (
          <WorkspaceShell {...shell} active={inbox ? "Inbox" : active[view]}>{children}</WorkspaceShell>
        )}
      </div>
      </ContextMenu>
      <input id={upload} type="file" multiple hidden onChange={(event) => {
        const el = event.currentTarget;
        if (el.files?.length) {
          uploads.add(sourceFiles(Array.from(el.files)), here);
          if (overview) go({space});
        }
        el.value = "";
      }}/>
      {(modal === "new" || modal === "rename") && (
        <Dialog open size="sm" title={modal === "new" ? "Create folder" : "Rename"}
          onOpenChange={(visible) => { if (!visible) close(); }}
          footer={<>
            <WorkspaceButton variant="secondary" onClick={close}>Cancel</WorkspaceButton>
            <WorkspaceButton type="submit" form="folder-name" disabled={!validName(name.trim())} loading={commands.busy}>
              {modal === "new" ? "Create" : "Rename"}
            </WorkspaceButton>
          </>}>
          <form id="folder-name" onSubmit={(event) => {event.preventDefault();void saveName();}}>
            <TextField label={modal === "new" ? "Folder name" : "Name"} autoFocus value={name} onFocus={(event) => event.target.select()}
              onChange={(event) => setName(event.target.value)} error={commands.error || undefined}/>
          </form>
        </Dialog>
      )}
      {(modal === "settings" || modal === "create" || modal === "search") && (
        <Dialog open title={title} onOpenChange={(visible) => {if (!visible) close();}}>
          <CommandMenu autoFocus placeholder={modal === "search" ? "Search files…" : title} onClose={close}
            groups={modal === "search" ? [
              {id:"locations",label:"Locations",commands:[...navigation,...groups.flatMap((group) => group.items)].map(({label,icon:Icon}) => ({id:label,label,icon:<Icon/>}))},
            ] : [{id:"actions",label:title,commands:menu.map(({label}) => ({id:label,label}))}]}
            onRun={(id, query) => {
              if (id === "ask" && query?.trim()) {close();search(query.trim());return;}
              close();
              if (modal === "search") shell.onNavigate(id);
              else menu.find((action) => action.label === id)?.onSelect?.();
            }}/>
        </Dialog>
      )}
      {modal === "templates" && <Templates here={here} name={folderName} close={close} draft={(item) => draft(item, here)} />}
      {modal === "help" && <Dialog open title="Files" onOpenChange={close}
        description="Your folders and files belong to the workspace shown in the sidebar. Select a folder to open it or use Upload files to add files from this device."
        footer={<><WorkspaceButton variant="secondary" icon={<Book/>} onClick={()=>{close();org.show("keys");}}>Keyboard shortcuts</WorkspaceButton>
        <WorkspaceButton icon={<Search/>} onClick={fileSearch}>Search files</WorkspaceButton></>}/>}
      {screen && !modal && commands.error && <Dialog open title="Files" description={commands.error} onOpenChange={() => commands.setError("")}/>}
    </>
  );
}
