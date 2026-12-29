import type { MenuItem } from "../../components/data";
import type { Glyph } from "./symbol";

export type MenuKind = "create" | "settings" | "row" | "bulk" | "branch";
export type FileMenuItem = MenuItem & { newTab?: boolean };
export type Option = FileMenuItem & { symbol: Glyph; shortcut?: string; tone?: string };
export type FileMenuGroup = { title: string; items: Option[] };
type Rule = [label: string, glyph: Glyph, shortcut?: string, tone?: string];
type Group = [title: string, order: Rule[]];
const create: Group[] = [
  [
    "Add to Files",
    [
      ["New folder", "folder", undefined, "brand"],
      ["Upload files", "upload", undefined, "brand"],
      ["Upload folder", "move"],
      ["Scan document", "scan"],
      ["Limited folder", "lock"],
      ["Meeting folder", "calendar"],
    ],
  ],
  [
    "Create",
    [
      ["Document · Word", "file", undefined, "word"],
      ["Workbook · Excel", "sheet", undefined, "workbook"],
      ["Presentation · PowerPoint", "presentation", undefined, "slides"],
      ["Spreadsheet · CSV", "grid", undefined, "workbook"],
      ["Document · Markdown", "markdown"],
      ["Code snippet", "code"],
      ["Text file", "text"],
      ["Templates and forms", "collection"],
    ],
  ],
  [
    "Import and protect",
    [
      ["Import from Drive", "download"],
      ["Receive a file", "inbox"],
      ["Encrypted file", "shield"],
      ["Open protected Office file", "lock"],
      ["Add app shortcut", "shortcut"],
      ["Supported formats", "info"],
    ],
  ],
];
const settings: Group[] = [
  [
    "Your Files",
    [
      ["Preferences", "filters"],
      ["Keyboard shortcuts", "keyboard", "?"],
      ["Private drafts", "edit"],
      ["File recovery", "restore"],
      ["Storage", "disk"],
      ["Refresh files", "refresh"],
    ],
  ],
  [
    "Apps and devices",
    [
      ["Devices and transfers", "offline"],
      ["Connected apps", "grid"],
      ["App shortcuts", "shortcut"],
    ],
  ],
  [
    "Access and activity",
    [
      ["Access review", "eye"],
      ["Activity", "recent"],
      ["Sharing policy", "people"],
      ["Data protection", "shield"],
      ["Preservation", "lock"],
      ["Workspace labels", "label"],
      ["Team library roles", "person"],
      ["Member and team departures", "move"],
      ["Turn off edit links", "link"],
    ],
  ],
];
const row: Group[] = [
  [
    "File",
    [
      ["Choose folder", "check"],
      ["Choose file", "check"],
      ["Open folder", "folder"],
      ["Preview", "eye"],
      ["Open in new tab", "external"],
      ["Download", "download"],
      ["Download as ZIP", "download"],
      ["Download options", "download"],
      ["View details", "info", "Alt ↵"],
      ["File details and versions", "restore"],
      ["Show file location", "folder"],
      ["Search in folder", "search"],
      ["Make available offline", "offline"],
      ["Manage offline copy", "offline"],
      ["Sync folder", "refresh"],
      ["Highlights", "bubble"],
    ],
  ],
  [
    "Access",
    [
      ["Share", "person"],
      ["Copy link", "link"],
      ["Manage external access", "external"],
      ["View restrictions", "lock"],
      ["Hand over management", "people"],
    ],
  ],
  [
    "Organize",
    [
      ["Rename", "edit", "F2"],
      ["Move to", "move"],
      ["Move to…", "move"],
      ["Move to team library…", "people"],
      ["Copy", "copy", "mod C"],
      ["Copy to clipboard", "copy", "mod C"],
      ["Cut", "cut", "mod X"],
      ["Make a copy…", "file"],
      ["Add shortcut…", "shortcut"],
      ["Add to starred", "star"],
      ["Remove from starred", "star"],
      ["Add to collection", "collection"],
      ["Remove from collection", "collection"],
      ["Apply label", "label"],
      ["Folder color…", "palette"],
      ["Copy to another account…", "external"],
    ],
  ],
  [
    "More actions",
    [
      ["Ask about this file", "bubble"],
      ["Ask about selection", "bubble"],
      ["Plan file actions…", "list"],
      ["Restore by time", "restore"],
      ["Remove from recent", "recent"],
      ["Restore", "restore"],
      ["Move to trash", "bin", "Del"],
      ["Delete forever", "bin"],
    ],
  ],
];
// Presentation only. Every command, including an unclassified action, keeps its
// original capability checks, handler and accessible label from the caller.
export function groupsFor(kind: MenuKind, items: MenuItem[]): FileMenuGroup[] {
  const loose = new Set(items);
  const result: FileMenuGroup[] = [];
  const spec = kind === "branch" ? [] : kind === "create" ? create : kind === "settings" ? settings : row;
  for (const [title, keys] of spec) {
    const found: Option[] = [];
    for (const [label, symbol, shortcut, tone] of keys) {
      const option = items.find((i) => i.label === label);
      if (!option) continue;
      loose.delete(option);
      found.push({ ...option, symbol, shortcut, tone });
    }
    if (found.length) result.push({ title: title === "File" && items.some((i) => i.label === "Open folder") ? "Folder" : title, items: found });
  }
  if (loose.size) result.push({ title: "", items: [...loose].map((option) => ({ ...option, symbol: kind === "branch" ? "folder" : "right" })) });
  return result;
}
