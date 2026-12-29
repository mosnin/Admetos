import { createContext, useContext } from "react";
import type { FilePosition, ParsedFileAnchor } from "@admetos/collab/files";
import type { CollabThread } from "../client/collab";
import type { useThreads } from "./collab";

/** The file viewer and Collab share one list of threads. A record outside
 * the viewer does not need a Files dependency or an extra room request. */
export interface ReviewTools {
  fileId: string;
  source: ReturnType<typeof useThreads>;
  canComment: boolean;
  assignment?: (thread:CollabThread)=>import("react").ReactNode;
  anchor?: string;
  active?: string;
  target?: ParsedFileAnchor;
  points: { thread: CollabThread; at: ParsedFileAnchor }[];
  label: (anchor: string) => string;
  comment: (position: FilePosition) => void;
  jump: (thread: CollabThread) => void;
  clear: () => void;
}
export const FileReview = createContext<ReviewTools | null>(null);
export const useFileReview = () => useContext(FileReview);
// A version-scoped search result can guide the reader even when comments
// are disabled. It never opens a thread or provides file access.
export const FileMatchLocation = createContext<import("@admetos/contracts").FileTextLocation|undefined>(undefined);
export const useFileMatchLocation = () => useContext(FileMatchLocation);
