// The window: the sidebar on the window background and every view in one inset card.
// Adapted from yoji (Apache-2.0): window, sidebar, nav row and account row anatomy (styles/shell.css).
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router";
import { LiveNumber } from "./components/live-number";
import { Agents, Billing, Chat, Connections, Drive, Governance, Home, type Icon, Org, Theme, Work } from "./components/icons";
import { Avatar } from "./components/ui";
import type { Viewer } from "./client/types";
import { useResource } from "./lib/data";
import { accountsUrl } from "./lib/links";
import { toggleTheme } from "./lib/theme";

const ShellContext = createContext<{ openNav: () => void; viewer: Viewer | null }>({ openNav: () => {}, viewer: null });
export const useShell = () => useContext(ShellContext);

interface Nav {
  to: string;
  label: string;
  icon: Icon;
  count?: number;
  attention?: boolean;
}

export function Shell({ children }: { children: ReactNode }) {
  const viewer = useResource("viewer", (c) => c.viewer());
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);

  const v = viewer.status === "ready" ? viewer.data : null;
  const asks = waiting.status === "ready" ? waiting.data.filter((a) => a.mayVote).length : 0;
  // A solo account sees no org chrome (JOBS.md): Org appears only in a team workspace.
  const team = v ? !v.workspace.personal : false;

  const work: Nav[] = [
    { to: "/", label: "Home", icon: Home, count: asks || undefined, attention: asks > 0 },
    { to: "/agents", label: "Agents", icon: Agents },
    { to: "/work", label: "Work", icon: Work },
    { to: "/chat", label: "Chat", icon: Chat },
    { to: "/drive", label: "Drive", icon: Drive },
  ];
  const control: Nav[] = [
    { to: "/connections", label: "Connections", icon: Connections },
    { to: "/governance", label: "Governance", icon: Governance },
    { to: "/billing", label: "Billing", icon: Billing },
    ...(team ? [{ to: "/org", label: "Members", icon: Org }] : []),
  ];

  return (
    <ShellContext.Provider value={{ openNav: () => setOpen(true), viewer: v }}>
      <div className="win">
        {open ? <div className="scrim" onClick={() => setOpen(false)} aria-hidden /> : null}
        <nav className="side" aria-label="Admetos" data-open={open ? "" : undefined}>
          <div className="side-head">
            <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-primary text-[0.75rem] font-semibold text-primary-foreground" aria-hidden>
              A
            </span>
            <span className="side-me-text min-w-0 truncate text-[0.875rem] font-[560] tracking-[-0.02em]">{v?.workspace.name ?? "Admetos"}</span>
          </div>
          {work.map((n) => (
            <NavRow key={n.to} {...n} />
          ))}
          <div className="side-sec">{team ? "Workspace" : "Controls"}</div>
          <div className="side-sec-rule" aria-hidden />
          {control.map((n) => (
            <NavRow key={n.to} {...n} />
          ))}
          <div className="side-foot">
            <button type="button" className="ni rounded-lg" onClick={toggleTheme}>
              <Theme size={16} />
              <span className="ni-t">Appearance</span>
            </button>
            {v ? (
              <a className="side-me rounded-lg" href={accountsUrl(v.workspace, "account")}>
                <Avatar name={v.person.name} size={28} />
                <span className="side-me-text min-w-0">
                  <span className="block truncate text-[0.8125rem] font-medium">{v.person.name}</span>
                  <span className="block truncate text-[0.75rem] text-faint">{v.workspace.personal ? "Personal" : v.workspace.role === "member" ? "Member" : v.workspace.role === "admin" ? "Admin" : "Owner"}</span>
                </span>
              </a>
            ) : (
              <div className="side-me" aria-hidden>
                <span className="skel-bar size-7 rounded-full" />
              </div>
            )}
          </div>
        </nav>
        <div className="frame">
          <main className="panel rounded-lg">{children}</main>
        </div>
      </div>
    </ShellContext.Provider>
  );
}

function NavRow({ to, label, icon: I, count, attention }: Nav) {
  return (
    <NavLink to={to} end={to === "/"} className="ni rounded-lg" title={label}>
      {({ isActive }) => (
        <>
          <I size={16} variant={isActive ? "solid" : "outline"} />
          <span className="ni-t">{label}</span>
          {count ? (
            <span className="n tabular rounded-full" data-attention={attention ? "" : undefined} aria-label={`${count} waiting`}>
              <LiveNumber value={count} />
            </span>
          ) : null}
        </>
      )}
    </NavLink>
  );
}
