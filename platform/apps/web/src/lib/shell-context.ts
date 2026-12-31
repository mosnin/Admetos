// What the shell offers every page: the viewer, the phone drawer, and the slot above the current screen where its header stays visible.
import { createContext, useContext } from "react";
import type { SetupState, Viewer } from "../client/types";

export interface ShellCtx {
  setup?: SetupState;
  openNav: () => void;
  viewer: Viewer | null;
  /** The page names itself: the tab title and the search dialog read it. */
  setCrumb: (title: string | null) => void;
  /** Where PageHeader portals to; null outside the shell (a test or a gallery fixture draws it in place). */
  headerSlot: HTMLElement | null;
}
export const ShellContext = createContext<ShellCtx>({ openNav: () => {}, viewer: null, setCrumb: () => {}, headerSlot: null });
export const useShell = () => useContext(ShellContext);
