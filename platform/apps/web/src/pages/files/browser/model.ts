import type { FilesView } from "../../../client/port";
import type { DriveSpaceChoice } from "../../../client/types";

export type View = FilesView | "trash" | "home";

export type Action =
  | "within"
  | "move"
  | "trash"
  | "restore"
  | "purge"
  | "cut"
  | "clipboard"
  | "ask"
  | "plan"
  | "shortcut"
  | "copy"
  | "rename"
  | "link"
  | "share"
  | "star"
  | "unstar"
  | "forget"
  | "download"
  | "location"
  | "color";

export interface Destination {
  manage?: boolean;
  inbox?: boolean;
  overview?: boolean;
  collection?: string;
  view?: View;
  folder?: string;
  space?: DriveSpaceChoice;
  appTrash?: boolean;
  searchFolder?: boolean;
}
