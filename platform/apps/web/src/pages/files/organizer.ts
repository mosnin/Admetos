import type { FilesProfile, FilesSettings } from "@admetos/contracts";
import type { DriveItem, DriveSpaceChoice } from "../../client/types";
import type { Destination } from "./browser/model";
import type { Commands } from "./actions/use-commands";
import { useFileDrag } from "./file-drag";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { spaceOptions } from "./actions/locations";
import { useViewChoices } from "../../components/file-preferences";
import { useState, useEffect, useRef, createContext, useContext, useEffectEvent } from "react";
import { useRecordsPage } from "./record-queue";
import { useTaskList } from "./work-items";
import { failed } from "./actions/feedback";
import { appName } from "../../lib/format";
import { focusRow } from "./actions/naming";

const defaultProfile: FilesProfile = {
  settings: { start: "overview", density: "comfortable", rail: true, suggestions: true },
  collections: [],
  labels: [],
};

type Panel =
  | "appearance"
  | "labelWatch"
  | "workspaces"
  | "preservation"
  | "devices"
  | "teamRoles"
  | "classification"
  | "dataRules"
  | "exits"
  | "accessReview"
  | "policy"
  | "options"
  | "keys"
  | "addGroup"
  | "manageLabels";

export type Selection = { action: "collect" | "label"; items: DriveItem[] };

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
  const inbox = useResource("files:inbox", (c) => c.files({ op: "inbox" }), "fresh");
  const policy = useResource("files:policy", (c) => c.files({ op: "policy" }));
  const [teamMove, transfer] = useState<DriveItem>();
  const destinations = (members.data?.teams ?? [])
    .filter((t) => manager || spaces.some((s) => s.value === "team:" + t.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const canTransfer = (d: DriveItem) =>
    !!destinations.length && !personal && !d.readOnly && !d.sharedSpace && d.space === "private" && !d.trashedAt && !d.limited;
  const [handoff, offer] = useState<string>();
  const handoffs = useResource("files:handoffs", (c) => (personal ? Promise.resolve(null) : c.files({ op: "handoffs" })), "fresh");
  const approvals = useResource(
    "files:approval-count",
    (c) => (personal ? Promise.resolve(null) : c.files({ op: "approvalQueue", view: "mine" })),
    "fresh",
  );
  const awaiting = approvals.error ? 0 : (approvals.data?.items.length ?? 0);
  const records = useRecordsPage();
  const assignments = useTaskList();
  const pending =
    assignments.count +
    records.count +
    (handoffs.data?.incoming ?? 0) +
    awaiting +
    (inbox.data?.incoming.filter((a) => a.state === "pending").length ?? 0) +
    (inbox.data?.requests.length ?? 0) +
    (inbox.data?.notices.length ?? 0) +
    (inbox.data?.conversations.filter((c) => c.unread > 0).length ?? 0);
  const reloadInbox = inbox.reload, reloadPolicy = policy.reload, reloadApprovals = approvals.reload, reloadHandoffs = handoffs.reload;
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) {
        reloadInbox();
        reloadApprovals();
        reloadHandoffs();
        reloadPolicy();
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
  }, [reloadInbox, reloadPolicy, reloadApprovals, reloadHandoffs]);
  useEffect(() => {
    if (tick) {
      reloadApprovals();
      reloadHandoffs();
    }
  }, [tick, reloadApprovals, reloadHandoffs]);
  const profile = source.data ?? defaultProfile;
  const [panel, show] = useState<Panel>();
  const [copySource, accountCopies] = useState<DriveItem | null>();
  const [desktop, showDesktop] = useState<{ root: string; name: string } | null>();
  const [syncRoot, syncFolder] = useState<{ root: string; name: string; space: DriveSpaceChoice }>();
  const [selection, select] = useState<Selection>();
  const [details, setDetails] = useState<DriveItem>();
  const [neighbors, order] = useState<DriveItem[]>([]);
  const [inspectorTab, showInspectorTab] = useState<"details" | "activity" | "preview">("details");
  const [sidePreview, side] = useState<"" | "preview" | "previous" | "next">("");
  const fromSuggestion = useRef(false);
  const inspect = (item?: DriveItem, suggested = false, files?: DriveItem[], mode: typeof sidePreview = "") => {
    fromSuggestion.current = suggested;
    order(files ?? []);
    side(mode);
    showInspectorTab(mode ? "preview" : "details");
    setDetails(item);
  };
  const [drawer, openDrawer] = useState(false);
  const [group, editGroup] = useState<{ id: string; name: string }>();
  const [optimistic, setOptimistic] = useState<FilesSettings>();
  const settings = optimistic ?? source.data?.settings ?? preferences.current ?? defaultProfile.settings;
  const save = (change: Partial<FilesSettings>) => {
    const next = { ...settings, ...change };
    setOptimistic(next);
    void preferences
      .save(() => client.files({ op: "profile", settings: next }))
      .then(source.set, (err: unknown) => {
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
        : (spaces.find((s) => s.value === space)?.label ?? destinations.find((t) => "team:" + t.id === space)?.name ?? "Team files");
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
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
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
    });
  useEffect(() => {
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return {
    records,
    assignments,
    inbox,
    handoffs,
    handoff,
    offer,
    teamMove,
    transfer,
    destinations,
    canTransfer,
    awaiting,
    policy,
    pending,
    manager,
    hasTeams: !!members.data?.teams.length,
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
    desktop,
    showDesktop,
    syncRoot,
    syncFolder,
    accountCopies,
    copySource,
    inspect,
    neighbors,
    sidePreview,
    inspectorTab,
    showInspectorTab,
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

export async function forGroups<T>(items: T[], work: (chunk: T[]) => Promise<unknown>, size = 100) {
  for (let i = 0; i < items.length; i += size) await work(items.slice(i, i + size));
}
