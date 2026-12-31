import type { DriveItem } from "../../../client/types";
import type { FileMenuItem as MenuItem } from "../menu-model";
import { linkPath } from "../attachments";
import { allowed, mayPurge } from "../team-rights";
import type { Action } from "./model";
import type { BrowserState } from "./use-browser";

/** The same item menu serves the list, grid and keyboard context menu.
 * The Worker checks each operation again when the user chooses it. */
export function itemMenu(state: BrowserState, d: DriveItem): MenuItem[] {
  const {
    props,
    org,
    offline,
    trash,
    picker: { picking, canPick },
    access: { restricted, exposures },
    actions: { open, inspectHere, removeRefs, folders, contentUrl },
  } = state;
  const { onAction, view } = props;
  const folder = d.kind === "folder";
  const action = (label: string, act: Action, opts: Partial<MenuItem> = {}): MenuItem => ({
    label,
    onSelect: () => onAction(act, [d]),
    ...opts,
  });
  if (trash)
    return mayPurge(d)
      ? [
          ...(allowed(d, "remove") ? [action("Restore", "restore")] : []),
          action("Delete forever", "purge", { danger: true, separator: true }),
        ]
      : [{ label: "View details", onSelect: () => inspectHere(d) }];
  const list: MenuItem[] = [{ label: folder ? "Open folder" : "Preview", onSelect: () => open(d) }];
  if (org.workspaceId && !props.choose && !props.chooseFolder) {
    const href = folder
      ? "/files?" + new URLSearchParams({ workspace: org.workspaceId, folder: d.id, ...(d.space ? { space: d.space } : {}) })
      : linkPath({ workspace: org.workspaceId, id: d.id, version: d.versionId });
    list.push({ label: "Open in new tab", href, newTab: true });
  }
  if (props.chooseFolder && folder && canPick(d)) list.unshift({ label: "Choose folder", onSelect: () => props.chooseFolder?.(d) });
  if (props.choose && !folder && canPick(d)) list.unshift({ label: "Choose file", onSelect: () => props.choose?.(d) });
  list.push({ label: "View details", onSelect: () => inspectHere(d) });
  if (!folder && d.versionId && !props.choose && !props.chooseFolder)
    list.push({ label: "Preview beside list", onSelect: () => inspectHere(d, true) });
  if (folder) list.push(action("Search in folder", "within"));
  if (picking) {
    if (view !== "home" && !d.restrictedParent && (d.folder || d.space)) list.push(action("Show file location", "location"));
    return list;
  }
  if (!folder && !props.choose && d.versionId && d.app === "drive") list.push(action("Ask about this file", "ask"));
  if (!folder && !props.choose && !props.chooseFolder && d.versionId && d.app === "drive")
    list.push(action("Plan file actions…", "plan"));
  if (!folder) list.push({ label: "File details and versions", onSelect: () => open(d, true) });
  if (view !== "home" && !d.restrictedParent && (d.folder || d.space)) list.push(action("Show file location", "location"));
  const blocked = restricted[d.id]?.denied ?? [];
  if (folder && offline && d.app === "drive" && !d.limited && !props.choose && !props.chooseFolder && !blocked.includes("offline"))
    list.push({ label: "Make available offline", onSelect: () => offline.batch([d]) });
  if (folder && !d.limited && d.space && !d.sharedSpace && !props.choose && !props.chooseFolder && !blocked.includes("offline")) {
    list.push({ label: "Sync folder", onSelect: () => org.syncFolder({ root: d.id, name: d.name, space: d.space! }) });
    if (!blocked.includes("external"))
      list.push({ label: "Connect to computer", onSelect: () => org.showDesktop({ root: d.id, name: d.name }) });
  }
  if (blocked.length) list.push({ label: "View restrictions", onSelect: () => (folder ? inspectHere(d) : open(d, true)) });
  if (!blocked.includes("download"))
    list.push(folder ? action("Download as ZIP", "download") : { label: "Download", href: contentUrl(d) });
  if (!blocked.includes("offline") && !folder && !props.choose && offline && d.versionId && d.app === "drive" && !d.limited)
    list.push({
      label: offline.has(d.id) ? "Manage offline copy" : "Make available offline",
      onSelect: () => offline.open(offline.has(d.id) ? undefined : d),
    });
  if (exposures[d.id]?.length && allowed(d, "share")) list.push(action("Manage external access", "share"));
  if (!props.choose && !props.chooseFolder && org.canTransfer(d) && !blocked.includes("share"))
    list.push({ label: "Move to team library…", onSelect: () => org.transfer(d) });
  if (!d.readOnly && d.space === "private" && !d.limited && !d.sharedSpace && !props.personal && !props.choose && !props.chooseFolder)
    list.push({ label: "Hand over management", onSelect: () => org.offer(d.id) });
  if (allowed(d, "share")) list.push(action("Share", "share", { separator: true }));
  list.push(action("Copy link", "link"), action(d.starred ? "Remove from starred" : "Add to starred", d.starred ? "unstar" : "star"));
  list.push({ label: "Add to collection", onSelect: () => org.select({ action: "collect", items: [d] }) });
  list.push(action("Add shortcut…", "shortcut"));
  if (!blocked.includes("copy")) list.push(action("Copy", "clipboard"));
  if (
    !folder &&
    d.versionId &&
    d.space &&
    (d.space === "private" || org.manager) &&
    !d.sharedSpace &&
    !d.limited &&
    !d.restrictedParent &&
    !d.readOnly &&
    !props.choose &&
    !props.chooseFolder &&
    !blocked.some((r) => r === "external" || r === "download" || r === "copy")
  )
    list.push({ label: "Copy to another account…", onSelect: () => org.accountCopies(d) });
  if (allowed(d, "arrange") && !d.sharedSpace && d.space) list.push(action("Cut", "cut"));
  if (props.collection) list.push({ label: "Remove from collection", onSelect: () => void removeRefs([d]) });
  if (org.profile.labels.length && !d.readOnly)
    list.push({ label: "Apply label", onSelect: () => org.select({ action: "label", items: [d] }) });
  if (folder) list.push(action("Folder color…", "color"));
  if (view === "recent") list.push(action("Remove from recent", "forget"));
  if (allowed(d, "arrange")) {
    list.push(action("Rename", "rename", { separator: true }));
    if (!d.sharedSpace && (d.app === "drive" || d.space)) {
      const destinations = folders.filter((f) => f.id !== d.id && f.id !== d.folder && f.space === d.space).slice(0, 6);
      list.push(
        destinations.length && view === "home"
          ? {
              label: "Move to",
              items: [
                ...destinations.map((f) => ({ label: f.name, onSelect: () => onAction("move", [d], f) })),
                action("Another folder…", "move", { separator: true }),
              ],
            }
          : action("Move to…", "move"),
      );
    }
  }
  if (!blocked.includes("copy")) list.push(action("Make a copy…", "copy"));
  if (allowed(d, "remove")) list.push(action("Move to trash", "trash", { separator: true, danger: true }));
  return list;
}
