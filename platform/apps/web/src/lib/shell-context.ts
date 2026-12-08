// What the shell offers every page: the viewer, the phone drawer, and the breadcrumb's last step.
import { createContext, useContext } from "react";
import type { Viewer } from "../client/types";

export interface ShellCtx {
  openNav: () => void;
  viewer: Viewer | null;
  /** The page names itself for the breadcrumb (ViewHeader and PageHead do this). */
  setCrumb: (title: string | null) => void;
}
export const ShellContext = createContext<ShellCtx>({ openNav: () => {}, viewer: null, setCrumb: () => {} });
export const useShell = () => useContext(ShellContext);
