import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import {
  Avatar, Bot, ChevronDown, Clock, CreditCard, Folder, Grid2x2, Home, Key, Mail, Moon, PanelLeft, Search,
  Settings, ShieldCheck, Tooltip, Users, WorkspaceLogout, WorkspacePlug, X, type Glyph,
} from "./apollo";
import { InboxBell } from "./components/collab";
import { SearchDialog } from "./components/search-dialog";
import { useResource } from "./lib/data";
import { clientPage, identity, productPage, switchWorkspaceUrl, workspacePage } from "./lib/dashboard";
import { appName } from "./lib/format";
import { accountsUrl } from "./lib/links";
import { ShellContext, useShell } from "./lib/shell-context";
import { toggleTheme } from "./lib/theme";
export { useShell };

type Place = {name:string; icon:Glyph; to:string; document?:true};
const entry = (name:string, icon:Glyph, to:string, document?:true):Place => ({name,icon,to,document});
export function Shell({children}:{children:ReactNode}) {
  const user = useResource("viewer", c => c.viewer());
  const setup = useResource("setup", c => c.setup());
  const [search, find] = useState(false);
  const [slot, mount] = useState<HTMLElement|null>(null);
  const [crumb, setCrumb] = useState<string|null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const viewer = user.data ?? null;
  const ctx = useMemo(() => ({viewer, openNav: () => drawer.current?.showModal(), setCrumb, headerSlot:slot}), [viewer,slot]);
  useEffect(() => { drawer.current?.close(); find(false); }, [location.key]);
  useEffect(() => { document.title = (crumb || viewer?.workspace.name || "Workspace") + " · Admetos"; }, [viewer,crumb]);
  useEffect(() => {
    const onKey = (e:KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        find(true);
      }
    };
    window.addEventListener("keydown",onKey);
    return () => window.removeEventListener("keydown",onKey);
  }, []);
  if (!viewer) return null;
  const ws = viewer.workspace, admin = ws.role !== "member";
  const areas = [
    {id:"workspace", label:"Workspace", items:[
      entry("Home",Home,"/"), entry("Products",Grid2x2,workspacePage(ws.slug,"products"),true),
      entry("Drive",Folder,"/drive"), entry("Activity",Clock,"/work"),
    ]},
    {id:"agents", label:"Agents", items:[
      entry("Agent access",Bot,workspacePage(ws.slug,"agents"),true),
      entry("Approvals",ShieldCheck,workspacePage(ws.slug,"approvals"),true),
      entry("AI clients",Key,clientPage(ws.slug),true),
      entry("Messaging",Mail,identity+"/messaging",true),
    ]},
    {id:"manage", label:"Manage", items:[
      entry("Connections",WorkspacePlug,"/connections"),
      ...(!ws.personal ? [entry("Members",Users,"/org")] : []),
      ...(admin ? [entry("Billing",CreditCard,"/billing"),entry("Audit log",ShieldCheck,"/governance/audit")] : []),
      entry("Account",Settings,accountsUrl(ws,"account"),true),
    ]},
  ];
  const products = (setup.data?.products ?? []).map(id => entry(appName(id),Grid2x2,productPage(ws.slug,id),true));
  const commands = [...areas,{id:"products",label:"Connected products",items:products}].filter(group => group.items.length);
  const pages = commands.flatMap(group => group.items);
  const sidebar = (mobile:boolean) => <div className="workspace-rail">
    <header><Link className="ws-logo" to="/"><img src={import.meta.env.BASE_URL+"brand-mark-96.png"} width="28" height="28" alt=""/>Admetos</Link>
      {mobile && <button className="ws-icon" onClick={() => drawer.current?.close()} aria-label="Close navigation"><X size={18}/></button>}
    </header>
    <a className="ws-picker" href={switchWorkspaceUrl} aria-label={"Switch workspace. Current workspace is " + ws.name}>
      <Avatar name={ws.name} size={24} shape="square" aria-hidden/><span>{ws.personal ? "Personal workspace" : ws.name}</span><ChevronDown size={15}/>
    </a>
    <button className="ws-search" onClick={() => {drawer.current?.close(); find(true);}}>
      <Search size={17}/>Search<kbd>⌘ K</kbd>
    </button>
    <nav aria-label="Workspace">
      {areas.map(group => <section key={group.id}>
        <h2>{group.label}</h2>
        {group.items.map(({name,icon:Icon,to,document}) => document
          ? <a key={name} href={to}><Icon size={17}/>{name}</a>
          : <NavLink key={name} to={to} end={to === "/"}><Icon size={17}/>{name}</NavLink>)}
      </section>)}
    </nav>
    <footer>
      <a href={accountsUrl(ws,"account")}><Avatar name={viewer.person.name} size={24} aria-hidden/><span>{viewer.person.name}</span></a>
      <form method="post" action="/auth/logout"><Tooltip content="Sign out"><button className="ws-icon" aria-label="Sign out"><WorkspaceLogout size={17}/></button></Tooltip></form>
    </footer>
  </div>;
  return <ShellContext.Provider value={ctx}>
    <div className="ws-shell">
      <a href="#workspace" className="ws-skip">Skip to content</a>
      <aside>{sidebar(false)}</aside>
      <dialog ref={drawer} className="ws-drawer" aria-label="Navigation"
        onClick={e=>{if(e.target===drawer.current)drawer.current.close()}}>{sidebar(true)}</dialog>
      <div className="ws-body">
        <div className="ws-bar">
          <button className="ws-icon ws-open" aria-label="Open navigation" onClick={ctx.openNav}><PanelLeft size={18}/></button>
          <div ref={mount} className="ws-slot"/>
          <div className="ws-tools">
            <button onClick={()=>find(true)} className="ws-icon ws-open" aria-label="Search"><Search size={17}/></button>
            <InboxBell/>
            <Tooltip content="Switch theme"><button className="ws-icon" onClick={toggleTheme} aria-label="Switch theme"><Moon size={17}/></button></Tooltip>
          </div>
        </div>
        <main id="workspace" key={location.pathname} tabIndex={-1}>{children}</main>
      </div>
    </div>
    {search && <SearchDialog close={()=>find(false)}
      groups={commands.map(group=>({id:group.id,label:group.label,commands:group.items.map(({icon:Icon,name,to})=>({id:to,label:name,icon:<Icon size={16}/>}))}))}
      run={id=>{
        const place = pages.find(p => p.to === id);
        if (place?.document) window.location.assign(place.to);
        else if (place) navigate(place.to);
      }}/>}
  </ShellContext.Provider>;
}
