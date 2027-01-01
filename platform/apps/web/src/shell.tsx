import { RowAction } from "./components/actions";
// The current route owns its workspace area. Files starts with a compact product rail.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useLocation, useMatch, useNavigate } from "react-router";
import type { Agent, SetupState, Viewer } from "./client/types";
import { Orb, agentCounts } from "./components/agent";
import { AgentDockSheet, dockAgents, useDockLink } from "./components/agent-dock";
import { BrandLogo } from "./components/brand-logo";
import { WorkspaceAiNetwork as Agents, Receipt as Billing, CircleCheck as CheckCircle, MessageCircle as Chat, ChevronsUpDown as ChevronUpDown, WorkspacePlug as Connections, FolderOpen as Drive, ShieldCheck as Governance, Home, type OrbitIcon as Icon, Users as Org, PanelLeft, Grid2x2 as Products, Search, Moon as Theme, Briefcase as Work } from "@orbit/core/icons";
import { GettingStarted, ProgressRing } from "./components/intro";
import { Menu } from "./components/data";
import { LiveNumber } from "./components/live-number";
import { type Place, SearchDialog } from "./components/search-dialog";
import { Avatar, cx } from "./components/ui";
import { useCollab } from "./lib/collab";
import { useResource } from "./lib/data";
import { accountsUrl } from "./lib/links";
import { dashboardPilot, fullPage, switchWorkspaceUrl, workspacePage } from "./lib/dashboard";
import { SETUP_STEPS, stepsDone } from "./lib/onboarding/steps";
import { type ShellCtx, ShellContext, useShell } from "./lib/shell-context";
import { setSidebarFolded, sidebarFolded, toggleTheme } from "./lib/theme";

export { useShell };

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
  const agents = useResource("agents", (c) => c.agents());
  const setup = useResource("setup", (c) => c.setup());
  const [drawer, setDrawer] = useState(false);
  const [folded, setFolded] = useState(sidebarFolded);
  const [search, setSearch] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [crumb, setCrumb] = useState<string | null>(null);
  const location = useLocation();
  const collaboration = useCollab();
  const files = /^\/(files|drive)\/?$/.test(location.pathname);
  const compact = folded;
  const fold = setFolded;
  const navigate = useNavigate();
  useEffect(() => setDrawer(false), [location.pathname]);
  // A workspace that has not been set up opens on setup; once it is, home is home.
  const fresh = setup.status === "ready" && !setup.data.done;
  useEffect(() => {
    if (!dashboardPilot && fresh && location.pathname === "/") navigate(`/welcome${location.search}`, { replace: true });
  }, [fresh, location.pathname, location.search, navigate]);
  useEffect(() => setSidebarFolded(folded), [folded]);
  useEffect(() => {
    document.title = crumb ? `${crumb} · Admetos` : "Admetos";
  }, [crumb]);
  // Cmd K or Ctrl K opens search from anywhere.
  useEffect(() => {
    if (files) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [files]);

  const v = viewer.status === "ready" ? viewer.data : null;
  const roster = agents.status === "ready" ? agents.data : [];
  const asks = waiting.status === "ready" ? waiting.data.filter((a) => a.mayVote).length : 0;
  const working = roster.filter((a) => a.state === "working").length;
  // A solo account sees no org chrome (JOBS.md): Members appears only in a team workspace.
  const team = v ? !v.workspace.personal : false;
  const nav: Nav[][] = [
    [
      { to: "/", label: "Home", icon: Home },
      { to: "/files", label: "Files", icon: Drive },
      { to: "/agents", label: "Agents", icon: Agents, count: agentCounts(roster).total || undefined },
      { to: "/work", label: "Work", icon: Work, count: working || undefined },
      { to: "/chat", label: "Chat", icon: Chat },
      { to: "/governance", label: "Approvals", icon: Governance, count: asks || undefined, attention: asks > 0 },
    ],
    team ? [{ to: "/org", label: "Members", icon: Org }] : [],
  ];
  if (dashboardPilot && v) {
    const { workspace } = v;
    nav[0] = [
      { to: workspacePage(workspace.slug), label: "Home", icon: Home },
      { to: "/files", label: "Files", icon: Drive },
      ...(collaboration ? [{ to: "/work?fileWork=open", label: "File assignments", icon: CheckCircle }] : []),
      { to: workspacePage(workspace.slug, "products"), label: "Products", icon: Products },
      { to: workspacePage(workspace.slug, "agents"), label: "Agents", icon: Agents },
      { to: workspacePage(workspace.slug, "activity"), label: "Activity", icon: Work },
      { to: workspacePage(workspace.slug, "approvals"), label: "Approvals", icon: Governance },
    ];
    nav[1] = team ? [{ to: accountsUrl(workspace, "members"), label: "Members", icon: Org }] : [];
  }
  const places: Place[] = [...nav.flat(), ...workspacePlaces(v)].map(({ to, label, icon }) => ({ to, label, icon }));
  const pending = !dashboardPilot && setup.status === "ready" && !setup.data.done ? setup.data : null;
  const ctx = useMemo<ShellCtx>(() => ({ openNav: () => (setFolded(false), setDrawer(true)), viewer: v, setCrumb, headerSlot: slot }), [v, slot]);

  if (files) return <ShellContext.Provider value={ctx}>{children}</ShellContext.Provider>;
  return (
    <ShellContext.Provider value={ctx}>
      <div className="dashboard-shell fixed inset-0 flex overflow-hidden bg-canvas" data-product="dashboard" data-folded={compact || undefined}>
        {!compact ? <Sidebar open={drawer} onClose={() => setDrawer(false)} onFold={() => fold(true)} onSearch={() => setSearch(true)} viewer={v} nav={nav} agents={roster} setup={pending} /> : null}
        <Rail onExpand={() => fold(false)} onSearch={() => setSearch(true)} viewer={v} nav={nav} agents={roster} className={cx("apps-rail", !compact && "min-[981px]:hidden")} />
        <main className="app-stage flex min-w-0 flex-1 flex-col overflow-hidden">
          <div ref={setSlot} className="contents" />
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </main>

      </div>
      <AgentDockSheet agents={roster} />
      <SearchDialog open={search} onClose={() => setSearch(false)} places={places} agents={roster} />
    </ShellContext.Provider>
  );
}

/** Sidebar rows: 30px, 16px glyphs, quiet until hovered, a soft fill and a solid glyph when current. */
const rowBase = "press flex h-[30px] w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-[13px] font-medium";
const rowCls = ({ isActive }: { isActive: boolean }) => cx(rowBase, isActive ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground");


function NavGlyph({ icon: I, to }: { icon: Icon; to: string }) {
  const here = useMatch({ path: fullPage(to) ? "/dashboard" : to.split("?")[0]!, end: to === "/" });
  return <I size={16} strokeWidth={here ? 2 : 1.5} className="shrink-0" />;
}

function NavRow({ to, label, icon, count, attention }: Nav) {
  if (fullPage(to)) {
    const Icon = icon;
    return <a href={to} className={rowCls({ isActive: false })}><Icon size={16} /><span>{label}</span></a>;
  }
  return (
    <NavLink to={to} end={to === "/"} className={rowCls}>
      <NavGlyph icon={icon} to={to} />
      <span className="min-w-0 truncate">{label}</span>
      {count ? (
        <span className={cx("ml-auto text-xs tabular", attention ? "font-semibold text-accent" : "font-normal text-faint")} aria-label={attention ? `${count} waiting on you` : String(count)}>
          <LiveNumber value={count} />
        </span>
      ) : null}
    </NavLink>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="px-2 pt-5 pb-1.5 text-[12px] font-medium text-muted-foreground">{title}</h2>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}

/** Workspace settings that Accounts owns: in the workspace menu and search, not the sidebar. */
function workspacePlaces(viewer: Viewer | null): Nav[] {
  const to = (surface: "connections" | "billing") =>
    dashboardPilot && viewer ? accountsUrl(viewer.workspace, surface) : "/" + surface;
  return [
    { to: to("connections"), label: "Connections", icon: Connections },
    { to: to("billing"), label: "Billing", icon: Billing },
  ];
}

function WorkspaceMenu({ viewer, compact }: { viewer: Viewer | null; compact?: boolean }) {
  const name = viewer?.workspace.name ?? "Admetos";
  const items = viewer
    ? [
        ...viewer.workspaces.map((w) => ({ label: w.name, checked: w.id === viewer.workspace.id, href: w.id === viewer.workspace.id ? undefined : "/auth/login?" + new URLSearchParams({ org: w.id, return_to: dashboardPilot ? "/files" : "/" }) })),
        ...(dashboardPilot ? [
          { label: "Switch workspace", href: switchWorkspaceUrl },
          { label: "Manage workspaces", href: "/dashboard/workspaces" },
          { label: "Create workspace", href: "/dashboard/new" },
          { label: "Account overview", href: workspacePage(viewer.workspace.slug) },
        ] : []),
        // A rule between the workspaces and what can be done in this one.
        ...[
          ...(viewer.workspace.personal ? [] : [{ label: "Invite people", href: accountsUrl(viewer.workspace, "members") }]),
          ...workspacePlaces(viewer).map(({ to, label }) => ({ label, href: to })),
          { label: "Account", href: accountsUrl(viewer.workspace, "account") },
        ].map((it, i) => (i === 0 ? { ...it, separator: true } : it)),
        { label: "Sign out", onSelect: signOut },
      ]
    : [];
  return (
    <Menu
      label="Workspace"
      align="start"
      items={items}
      trigger={({ open, toggle, ref }) => (
        <RowAction ref={ref} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={compact ? name : undefined} className={cx("press flex min-w-0 items-center gap-2 rounded-lg hover:bg-muted", compact ? "size-9 justify-center" : "-ml-1 px-1 py-0.5")}>
          <BrandLogo brand="admetos" size={compact ? 22 : 18} />
          {compact ? null : (
            <>
              <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">{name}</span>
              <ChevronUpDown size={13} className="shrink-0 text-muted-foreground" />
            </>
          )}
        </RowAction>
      )}
    />
  );
}

/** Sign out at the Worker (it ends the session at Accounts too). */
export function signOut() {
  window.dispatchEvent(new Event("admetos:signout"));
  const f = document.createElement("form");
  f.method = "POST";
  f.action = "/auth/logout";
  document.body.append(f);
  f.submit();
}

function IconBtn({ label, onClick, children, className }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <RowAction type="button" data-cue={onClick === toggleTheme ? "ripple" : undefined} onClick={onClick} aria-label={label} title={label} className={cx("press hit grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground", className)}>
      {children}
    </RowAction>
  );
}

function Sidebar({ open, onClose, onFold, onSearch, viewer, nav, agents, setup }: { open: boolean; onClose: () => void; onFold: () => void; onSearch: () => void; viewer: Viewer | null; nav: Nav[][]; agents: Agent[]; setup: SetupState | null }) {
  const [main, workspace] = nav as [Nav[], Nav[]];
  return (
    <>
      {open ? <RowAction type="button" aria-label="Close navigation" className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={onClose} /> : null}
      <aside
        aria-label="Admetos"
        className={cx(
          "flex w-[236px] shrink-0 flex-col overflow-hidden px-2.5 pt-4 pb-2.5 max-[1240px]:w-[200px] md:max-[980px]:hidden",
          open ? "max-md:fixed max-md:inset-y-2 max-md:left-2 max-md:z-40 max-md:w-[272px] max-md:rounded-xl max-md:bg-canvas max-md:shadow-float" : "max-md:hidden",
        )}
      >
        <div className="flex h-9 items-center gap-1 pr-0.5 pl-2">
          <div className="flex min-w-0 flex-1">
            <WorkspaceMenu viewer={viewer} />
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <IconBtn label="Search" onClick={onSearch}>
              <Search size={15} />
            </IconBtn>
            <IconBtn label="Fold sidebar" onClick={onFold} className="max-md:hidden">
              <PanelLeft size={15} />
            </IconBtn>
          </div>
        </div>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pt-3 pb-3">
          <div className="space-y-0.5">
            {setup ? <GetStarted setup={setup} /> : null}
            {main.map((n) => (
              <NavRow key={n.to} {...n} />
            ))}
          </div>
          {workspace.length ? (
            <Section title="Workspace">
              {workspace.map((n) => (
                <NavRow key={n.to} {...n} />
              ))}
            </Section>
          ) : null}
          <DockSection agents={agents} />
        </div>
        <SidebarFooter viewer={viewer} />
      </aside>
    </>
  );
}

function GetStarted({ setup }: { setup: SetupState }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const done = stepsDone(setup);
  const count = SETUP_STEPS.filter((s) => done[s.id]).length;
  return (
    <div className="relative">
      <RowAction ref={ref} type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="dialog" className={rowCls({ isActive: open })}>
        <ProgressRing value={count} total={SETUP_STEPS.length} />
        Get started
        <span className="ml-auto text-xs font-normal text-faint tabular">
          {count} of {SETUP_STEPS.length}
        </span>
      </RowAction>
      {open ? <GettingStarted anchor={ref} setup={setup} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/** Each agent at work, with what it is doing. Absent when nobody is working. */
function DockSection({ agents }: { agents: Agent[] }) {
  const { open, href } = useDockLink();
  const shown = dockAgents(agents);
  if (!shown.length) return null;
  return (
    <Section title="Working now">
      {shown.map((a) => (
        <Link key={a.id} to={href(a.id)} aria-current={open === a.id ? "true" : undefined} className={cx(rowCls({ isActive: open === a.id }), a.doing && "h-auto min-h-[30px] py-1")}>
          <Orb agent={a} size={16} />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{a.name}</span>
            {a.doing ? <span className="block truncate text-xs font-normal text-muted-foreground">{a.doing}</span> : null}
          </span>
        </Link>
      ))}
    </Section>
  );
}

function SidebarFooter({ viewer }: { viewer: Viewer | null }) {
  return (
    <div className="flex items-center gap-0.5 pt-2">
      {viewer ? (
        <a href={accountsUrl(viewer.workspace, "account")} className="press flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg pr-1 pl-1.5 text-left hover:bg-muted/60">
          <Avatar actor={{ type: "user", name: viewer.person.name }} size={28} />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">{viewer.person.name}</span>
            <span className="block truncate text-[12px] text-muted-foreground">{viewer.workspace.name}</span>
          </span>
        </a>
      ) : (
        <div className="flex h-11 flex-1 items-center pl-1.5" aria-hidden>
          <span className="skel-bar size-7 rounded-full" />
        </div>
      )}
      <IconBtn label="Switch theme" onClick={toggleTheme}>
        <Theme size={16} />
      </IconBtn>
    </div>
  );
}

/** The rail: the same places as glyphs, the agents at work as orbs. Folded at 981px and wider, always between 768 and 980px. */
function Rail({ onExpand, onSearch, viewer, nav, agents, className }: { onExpand: () => void; onSearch: () => void; viewer: Viewer | null; nav: Nav[][]; agents: Agent[]; className?: string }) {
  const { open, href } = useDockLink();
  const railCls = ({ isActive }: { isActive: boolean }) => cx("press relative grid size-9 place-items-center rounded-lg", isActive ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground");
  const shown = dockAgents(agents);
  return (
    <aside aria-label="Admetos" className={cx("flex w-[60px] shrink-0 flex-col items-center gap-0.5 overflow-y-auto pt-3 pb-2.5 max-md:hidden", className)}>
      <RowAction type="button" onClick={onExpand} className="press group mb-1 grid size-9 place-items-center rounded-lg hover:bg-muted max-[980px]:hidden" aria-label="Open sidebar" title="Open sidebar">
        <span className="group-hover:hidden">
          <BrandLogo brand="admetos" size={22} />
        </span>
        <PanelLeft size={17} className="hidden text-muted-foreground group-hover:block" />
      </RowAction>
      <span className="mb-1 min-[981px]:hidden">
        <WorkspaceMenu viewer={viewer} compact />
      </span>
      <RowAction type="button" onClick={onSearch} className={railCls({ isActive: false })} aria-label="Search" title="Search">
        <Search size={16} />
      </RowAction>
      {nav
        .filter((g) => g.length)
        .map((group, gi) => (
          <div key={gi} className="flex flex-col items-center gap-0.5">
            <div className="my-1 h-px w-6 bg-border" />
            {group.map(({ to, label, icon, count, attention }) => (
              fullPage(to) ?
              <a key={to} href={to} className={railCls({ isActive: false })} title={label} aria-label={label}><NavGlyph icon={icon} to={to} /></a> :
              <NavLink key={to} to={to} end={to === "/"} className={railCls} title={label} aria-label={attention && count ? `${label}, ${count} waiting on you` : label}>
                <NavGlyph icon={icon} to={to} />
                {attention && count ? <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-card px-1 text-center text-[10px] leading-4 font-semibold text-accent shadow-hairline tabular">{count}</span> : null}
              </NavLink>
            ))}
          </div>
        ))}
      {shown.length ? (
        <>
          <div className="my-1 h-px w-6 bg-border" />
          {shown.map((a) => (
            <Link key={a.id} to={href(a.id)} aria-current={open === a.id ? "true" : undefined} className={railCls({ isActive: open === a.id })} title={`${a.name}, working`} aria-label={`${a.name}, working`}>
              <Orb agent={a} size={20} />
            </Link>
          ))}
        </>
      ) : null}
      <div className="mt-auto flex flex-col items-center gap-1 pt-2">
        <RowAction type="button" data-cue="ripple" onClick={toggleTheme} className={railCls({ isActive: false })} aria-label="Switch theme" title="Switch theme">
          <Theme size={16} />
        </RowAction>
        {viewer ? (
          <a href={accountsUrl(viewer.workspace, "account")} className="press grid size-9 place-items-center rounded-lg hover:bg-muted" aria-label={viewer.person.name} title={viewer.person.name}>
            <Avatar actor={{ type: "user", name: viewer.person.name }} size={26} />
          </a>
        ) : null}
      </div>
    </aside>
  );
}
