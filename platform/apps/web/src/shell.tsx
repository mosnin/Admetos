// The window: the sidebar and a breadcrumb bar on the window background, every view in one inset card.
// Sidebar anatomy (workspace switcher, labelled sections with counts, account row) and the breadcrumb bar
// with search follow the owner's reference dashboard; the window, nav row and account row geometry are
// adapted from yoji (Apache-2.0; styles/shell.css). On a phone the sidebar is a drawer and the five most
// used places are a tab bar (JOBS.md, information architecture).
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import type { Viewer } from "./client/types";
import { agentCounts } from "./components/agent";
import { BrandLogo } from "./components/brand-logo";
import { Agents, Billing, Chat, ChevronRight, ChevronUpDown, Connections, Drive, Governance, Home, type Icon, More, Org, PanelLeft, Search, Theme, Work } from "./components/icons";
import { Menu } from "./components/kit";
import { LiveNumber } from "./components/live-number";
import { Avatar } from "./components/ui";
import { useResource } from "./lib/data";
import { accountsUrl } from "./lib/links";
import { type ShellCtx, ShellContext, useShell } from "./lib/shell-context";
import { toggleTheme } from "./lib/theme";

export { useShell };

interface Nav {
  to: string;
  label: string;
  icon: Icon;
  count?: number;
  attention?: boolean;
}

const SECTION_OF: Record<string, string> = {
  "": "Home",
  agents: "Agents",
  work: "Work",
  chat: "Chat",
  drive: "Drive",
  governance: "Approvals",
  connections: "Connections",
  billing: "Billing",
  org: "Members",
};

export function Shell({ children }: { children: ReactNode }) {
  const viewer = useResource("viewer", (c) => c.viewer());
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const agents = useResource("agents", (c) => c.agents());
  const [open, setOpen] = useState(false);
  const [crumb, setCrumb] = useState<string | null>(null);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);

  const v = viewer.status === "ready" ? viewer.data : null;
  const asks = waiting.status === "ready" ? waiting.data.filter((a) => a.mayVote).length : 0;
  const working = agents.status === "ready" ? agents.data.filter((a) => a.state === "working").length : 0;
  const agentCount = agents.status === "ready" ? agentCounts(agents.data).total : undefined;
  // A solo account sees no org chrome (JOBS.md): Members appears only in a team workspace.
  const team = v ? !v.workspace.personal : false;

  const main: Nav[] = [
    { to: "/", label: "Home", icon: Home },
    { to: "/agents", label: "Agents", icon: Agents, count: agentCount || undefined },
    { to: "/work", label: "Work", icon: Work, count: working || undefined },
    { to: "/chat", label: "Chat", icon: Chat },
    { to: "/drive", label: "Drive", icon: Drive },
  ];
  const control: Nav[] = [
    { to: "/governance", label: "Approvals", icon: Governance, count: asks || undefined, attention: asks > 0 },
    { to: "/connections", label: "Connections", icon: Connections },
    { to: "/billing", label: "Billing", icon: Billing },
  ];
  const workspace: Nav[] = team ? [{ to: "/org", label: "Members", icon: Org }] : [];

  const section = SECTION_OF[location.pathname.split("/")[1] ?? ""] ?? null;
  const ctx = useMemo<ShellCtx>(() => ({ openNav: () => setOpen(true), viewer: v, setCrumb }), [v]);

  return (
    <ShellContext.Provider value={ctx}>
      <div className="win">
        {open ? <div className="scrim" onClick={() => setOpen(false)} aria-hidden /> : null}
        <nav className="side" aria-label="Admetos" data-open={open ? "" : undefined}>
          <WorkspaceSwitcher viewer={v} />
          <div className="side-list">
            {main.map((n) => (
              <NavRow key={n.to} {...n} />
            ))}
            <div className="side-sec">Control</div>
            <div className="side-sec-rule" aria-hidden />
            {control.map((n) => (
              <NavRow key={n.to} {...n} />
            ))}
            {workspace.length ? (
              <>
                <div className="side-sec">Workspace</div>
                <div className="side-sec-rule" aria-hidden />
                {workspace.map((n) => (
                  <NavRow key={n.to} {...n} />
                ))}
              </>
            ) : null}
          </div>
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
                  <span className="block truncate text-[0.75rem] text-faint">{v.person.email}</span>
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
          <TopBar viewer={v} section={section} crumb={crumb} onMenu={() => setOpen(true)} />
          <main className="panel rounded-xl">{children}</main>
          <TabBar onMore={() => setOpen(true)} asks={asks} />
        </div>
      </div>
    </ShellContext.Provider>
  );
}

function WorkspaceSwitcher({ viewer }: { viewer: Viewer | null }) {
  const name = viewer?.workspace.name ?? "Admetos";
  const role = viewer ? (viewer.workspace.personal ? "Personal" : { owner: "Owner", admin: "Admin", member: "Member" }[viewer.workspace.role]) : "";
  const head = (
    <>
      <BrandLogo brand="admetos" size={26} />
      <span className="side-me-text min-w-0 flex-1">
        <span className="block truncate text-[0.875rem] font-[560] tracking-[-0.015em]">{name}</span>
        <span className="block truncate text-[0.75rem] text-faint">{role}</span>
      </span>
    </>
  );
  // The switcher appears only when there is a second workspace to switch to (JOBS.md).
  if (!viewer || viewer.workspaces.length < 2) return <div className="side-head">{head}</div>;
  return (
    <Menu
      label="Workspaces"
      align="start"
      items={viewer.workspaces.map((w) => ({ label: w.name, checked: w.id === viewer.workspace.id, href: w.id === viewer.workspace.id ? undefined : accountsUrl(w, "members") }))}
      trigger={({ open, toggle, ref }) => (
        <button ref={ref} type="button" className="side-head side-switch rounded-lg" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
          {head}
          <ChevronUpDown size={16} className="side-me-text shrink-0 text-faint" />
        </button>
      )}
    />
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
            <span className="n tabular" data-attention={attention ? "" : undefined} aria-label={attention ? `${count} waiting on you` : `${count}`}>
              <LiveNumber value={count} />
            </span>
          ) : null}
        </>
      )}
    </NavLink>
  );
}

/** The bar above the card: where you are, and search. On a phone it carries the menu button. */
function TopBar({ viewer, section, crumb, onMenu }: { viewer: Viewer | null; section: string | null; crumb: string | null; onMenu: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const leaf = crumb && crumb !== section ? crumb : null;
  return (
    <header className="tb">
      <button type="button" className="press hit phone-only grid size-8 place-items-center rounded-lg text-muted-foreground" aria-label="Open navigation" onClick={onMenu}>
        <PanelLeft size={18} />
      </button>
      <nav aria-label="Breadcrumb" className="tb-crumb min-w-0">
        <span className="tb-ws truncate">{viewer?.workspace.name ?? "Admetos"}</span>
        {section ? (
          <>
            <ChevronRight size={12} className="tb-sep shrink-0 text-faint" />
            {leaf ? (
              <Link to={`/${Object.entries(SECTION_OF).find(([, l]) => l === section)?.[0] ?? ""}`} className="tb-mid truncate">
                {section}
              </Link>
            ) : (
              <span className="tb-here truncate" aria-current="page">
                {section}
              </span>
            )}
          </>
        ) : null}
        {leaf ? (
          <>
            <ChevronRight size={12} className="tb-sep shrink-0 text-faint" />
            <span className="tb-here truncate" aria-current="page">
              {leaf}
            </span>
          </>
        ) : null}
      </nav>
      <form
        role="search"
        className="tb-search field rounded-lg max-sm:hidden"
        onSubmit={(e) => {
          e.preventDefault();
          navigate(`/work?q=${encodeURIComponent(q)}`);
        }}
      >
        <Search size={16} className="shrink-0 text-faint" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search work, agents and files" placeholder="Search" />
      </form>
      <Link to="/work" className="press hit phone-only ml-auto grid size-8 place-items-center rounded-lg text-muted-foreground" aria-label="Search">
        <Search size={18} />
      </Link>
    </header>
  );
}

/** Phone only: the four places people use most, and More for the rest (the drawer). */
function TabBar({ onMore, asks }: { onMore: () => void; asks: number }) {
  const tabs: Nav[] = [
    { to: "/", label: "Home", icon: Home, count: asks || undefined, attention: asks > 0 },
    { to: "/agents", label: "Agents", icon: Agents },
    { to: "/work", label: "Work", icon: Work },
    { to: "/chat", label: "Chat", icon: Chat },
  ];
  return (
    <nav className="tabbar phone-only" aria-label="Main">
      {tabs.map(({ to, label, icon: I, count }) => (
        <NavLink key={to} to={to} end={to === "/"} className="tbi">
          {({ isActive }) => (
            <>
              <span className="relative">
                <I size={20} variant={isActive ? "solid" : "outline"} />
                {count ? (
                  <span className="tbi-n tabular" aria-label={`${count} waiting on you`}>
                    {count}
                  </span>
                ) : null}
              </span>
              <span>{label}</span>
            </>
          )}
        </NavLink>
      ))}
      <button type="button" className="tbi" onClick={onMore}>
        <More size={20} />
        <span>More</span>
      </button>
    </nav>
  );
}

