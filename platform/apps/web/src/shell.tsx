import { lazy, Suspense, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import {
  Activity, ArrowLeftRight, ArrowUpRight, Blocks, Bot, Command, Folder,
  CircleHelp, House, LayoutGrid, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Plug, Search,
  ShieldCheck, Sun, UsersRound, Wallet, X, type LucideIcon,
} from "lucide-react";
import { Avatar } from "./apollo/components/Avatar";
import GlassDock from "./apollo/bencho/dock";
import type { SetupState, Viewer } from "./client/types";
import { useOnline } from "./lib/data";
import { ISSUER } from "./lib/links";
import { ShellContext, useShell } from "./lib/shell-context";
import { isDark, setSidebarFolded, sidebarFolded, toggleTheme } from "./lib/theme";

export { useShell };
const SearchDialog = lazy(() => import("./components/search-dialog").then(m => ({ default: m.SearchDialog })));

export interface Destination {
  to: string;
  label: string;
  icon: LucideIcon;
}
const home = { to: "/", label: "Home", icon: House };
const apps = { to: "/apps", label: "Apps", icon: LayoutGrid };
const setupLink = { to: "/mcp", label: "AI connections", icon: Blocks };
const files = { to: "/drive", label: "Drive", icon: Folder };
const events = { to: "/work", label: "Activity", icon: Activity };
const shortcuts = [home, setupLink, files, events, { to: "menu", label: "Menu", icon: Menu }];

export function Shell({ viewer, setup, children }: { viewer: Viewer; setup: SetupState; children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const online = useOnline();
  const drawer = useRef<HTMLDialogElement>(null);
  const [folded, fold] = useState(sidebarFolded);
  const [search, showSearch] = useState(false);
  const [dark, changeMode] = useState(isDark);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [crumb, setCrumb] = useState<string | null>(null);
  const { workspace, person } = viewer;
  const services = setup.services;
  const team = !workspace.personal;
  const canEdit = workspace.role !== "member";
  const sections: Array<{ title: string; destinations: Destination[] }> = [
    { title: "Workspace", destinations: [
      home, events, ...(setup.driveEnabled === false ? [] : [files]),
      { to: "/agents", label: "Agents", icon: Bot },
      apps,
    ] },
    { title: "Access", destinations: [
      setupLink,
      ...(services?.connections === false ? [] : [{ to: "/connections", label: "Integrations", icon: Plug }]),
      { to: "/governance", label: "Approvals & access", icon: ShieldCheck },
      ...(team ? [{ to: "/org", label: "Members", icon: UsersRound }] : []),
      ...(canEdit ? [{ to: "/billing", label: "Billing", icon: Wallet }] : []),
    ] },
  ];
  const places = [
    ...sections.flatMap(s => s.destinations),
    { to: "/mcp?view=tasks", label: "Plan a task", icon: Blocks },
    { to: "/mcp?view=tools", label: "Tool directory", icon: Search },
    { to: "/mcp?view=access", label: "Assistant permissions", icon: ShieldCheck },
    ...(canEdit ? [{ to: "/welcome", label: "Workspace setup", icon: Blocks }] : []),
  ];
  const dock = shortcuts.map(item => {
    const target = item === files && setup.driveEnabled === false ? apps : item;
    return { key: target.to, label: target.label, Icon: target.icon };
  });
  function select(key: string) {
    if (key === "menu") drawer.current?.showModal();
    else if (key !== location.pathname || location.search) navigate(key);
  }
  function openSearch() { drawer.current?.close(); showSearch(true); }
  function appearance() { toggleTheme(); changeMode(isDark()); }
  useEffect(() => {
    drawer.current?.close();
    if (location.pathname === "/work" && new URLSearchParams(location.search).has("work")) return;
    const page = document.querySelector<HTMLElement>(".workspace-body .panel-scroll");
    if (page) page.scrollTop = 0;
  }, [location.pathname, location.search]);
  useEffect(() => {
    document.title = [crumb, workspace.name, "Admetos"].filter(Boolean).join(" · ");
  }, [crumb, workspace.name]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (document.querySelector("dialog[open]") && !drawer.current?.open) return;
        event.preventDefault(); openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function navigation(mobile: boolean) {
    const ThemeIcon = dark ? Sun : Moon;
    const appearanceLabel = dark ? "Light appearance" : "Dark appearance";
    const FoldIcon = folded ? PanelLeftOpen : PanelLeftClose;
    return <>
      <div className="workspace-brand">
        <Link to="/" title={workspace.name} aria-label={workspace.name + " home"}>
          <img width={32} height={32} alt="" src="/brand-mark-96.png"/>
          <strong>{workspace.name}</strong>
        </Link>
        {mobile
          ? <button className="orbit-button" data-icon data-size="sm" data-variant="ghost" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X/></button>
          : <button className="orbit-button fold-nav" type="button" data-icon data-size="sm" data-variant="ghost"
            aria-label={folded ? "Expand sidebar" : "Fold sidebar"}
            onClick={() => { setSidebarFolded(!folded); fold(!folded); }}><FoldIcon/></button>}
      </div>
      <button type="button" className="workspace-find" onClick={openSearch} title="Search" aria-label="Search">
        <Search size={17}/><span>Search</span><kbd><Command size={11}/> K</kbd>
      </button>
      <nav aria-label="Workspace" className="workspace-nav">
        {sections.map(section => <section key={section.title}>
          <h2>{section.title}</h2>
          {section.destinations.map(({ to, label, icon: Icon }) =>
            <NavLink to={to} key={to} end={to === "/"} title={label} aria-label={label}
              onClick={() => drawer.current?.close()}>
              <Icon size={18} strokeWidth={1.75}/><span>{label}</span>
            </NavLink>)}
        </section>)}
        {canEdit && !setup.done && <NavLink className="workspace-onboard" title="Workspace setup" to="/welcome">
          <Blocks size={17}/><span>Finish setup</span>
        </NavLink>}
      </nav>
      <div className="workspace-account">
        <a href="https://admetos.org/docs/" target="_blank" rel="noopener noreferrer" title="Help" aria-label="Help">
          <CircleHelp size={17}/><span>Help</span><ArrowUpRight size={14}/>
        </a>
        <a href={(setup.issuer || ISSUER) + "/connect"} title="Switch workspace" aria-label="Switch workspace">
          <ArrowLeftRight size={17}/><span>Switch workspace</span><ArrowUpRight size={14}/>
        </a>
        <button type="button" onClick={appearance} title={appearanceLabel} aria-label={appearanceLabel}><ThemeIcon size={17}/><span>{appearanceLabel}</span></button>
        <div className="workspace-identity">
          <a href={(setup.issuer || ISSUER) + "/"} aria-label="Your account" title="Your account">
            <Avatar name={person.name || person.email} seed={person.id} decorative className="size-8"/>
            <span><strong>{person.name || person.email}</strong><small>{team ? workspace.role : "Personal account"}</small></span>
          </a>
          <form action="/auth/logout" method="post">
            <button type="submit" className="orbit-button" data-variant="ghost" data-size="sm" data-icon title="Sign out" aria-label="Sign out"><LogOut/></button>
          </form>
        </div>
      </div>
    </>;
  }

  return <ShellContext.Provider value={{ openNav: () => drawer.current?.showModal(), viewer, setup, setCrumb, headerSlot: slot }}>
    <div className="workspace-window" data-folded={folded}>
      <a className="orbit-skip" href="#workspace-content">Skip navigation</a>
      <aside className="workspace-sidebar">{navigation(false)}</aside>
      <main id="workspace-content" tabIndex={-1}>
        {!online && <p role="status" className="workspace-offline">Offline. Information may be out of date.</p>}
        <div ref={setSlot} className="workspace-slot"/>
        <div className="workspace-body">{children}</div>
      </main>
      <dialog className="workspace-drawer" aria-label="Navigation" ref={drawer}
        onClick={e => { if (e.target === drawer.current) drawer.current?.close(); }}>
        <div>{navigation(true)}</div>
      </dialog>
      <div className="workspace-dock">
        <GlassDock active={location.pathname} items={dock} onSelect={select} lift={6} magnify={1.22}/>
      </div>
    </div>
    {search && <Suspense fallback={<div role="status" className="drive-status">Opening search…</div>}><SearchDialog open onClose={() => showSearch(false)} places={places}
      agents={(setup.principals ?? []).filter(a => !a.revoked)}/></Suspense>}
  </ShellContext.Provider>;
}
