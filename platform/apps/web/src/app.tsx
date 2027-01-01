import { Suspense, useEffect, useRef } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import type { Viewer } from "./client/types";
import { Discussion } from "./components/collab";
import { PageHeader } from "./components/page";
import { Empty, ErrorState } from "./components/ui";
import { chunk } from "./lib/chunk";
import { CollabRoot, type ConnectCollab } from "./lib/collab";
import { useResource } from "./lib/data";
import { destinationFor, ISSUER, safeReturnPath } from "./lib/links";
import { Shell } from "./shell";

const HomePage = chunk(() => import("./pages/home"), "HomePage");
const AgentsPage = chunk(() => import("./pages/agents"), "AgentsPage");
const WorkPage = chunk(() => import("./pages/work"), "WorkPage");
const DrivePage = chunk(() => import("./pages/drive"), "DrivePage");
const ConnectionsPage = chunk(() => import("./pages/connections"), "ConnectionsPage");
const GovernancePage = chunk(() => import("./pages/governance"), "GovernancePage");
const BillingPage = chunk(() => import("./pages/billing"), "BillingPage");
const OrgPage = chunk(() => import("./pages/org"), "OrgPage");
const AppsPage = chunk(() => import("./pages/apps"), "AppsPage");
const McpPage = chunk(() => import("./pages/mcp"), "McpPage");
const WelcomePage = chunk(() => import("./pages/welcome"), "WelcomePage");
const RequestPage = chunk(() => import("./pages/request"), "RequestPage");

// Rendering tools may request every route. The browser loads just the chosen one.
export const preloadScreens = () => Promise.all([
  HomePage, AgentsPage, WorkPage, DrivePage, ConnectionsPage, GovernancePage, BillingPage,
  OrgPage, AppsPage, McpPage, WelcomePage, RequestPage, Discussion,
].map(screen => screen.preload()));

function Opening() {
  return <div className="workspace-loading" role="status"><img src="/brand-mark-96.png" width={36} height={36} alt=""/>Opening Admetos…</div>;
}

function DeepLink() {
  const location = useLocation();
  let urn = "";
  try { urn = decodeURIComponent(location.pathname.slice(3)); } catch { /* invalid path */ }
  const destination = destinationFor(urn);
  const href = destination.kind === "product" ? destination.href : null;
  useEffect(() => { if (href) window.location.replace(href); }, [href]);
  if (destination.kind === "app") return <Navigate to={destination.path} replace/>;
  return href ? <Opening/> : <NotFound/>;
}

function NotFound() {
  return <>
    <PageHeader title="Page unavailable"/>
    <Empty title="We couldn’t open this page" action={<Link className="orbit-button" to="/">Go to workspace</Link>}>
      Check the link and the workspace you’re signed in to.
    </Empty>
  </>;
}

type OptionalCollab = { connect?: ConnectCollab | undefined };

export function App({ connect }: OptionalCollab = {}) {
  const location = useLocation();
  // A file request is a private bearer link. It has no session, workspace navigation or identity probes.
  if (location.pathname.startsWith("/r/")) return <Suspense fallback={<Opening/>}>
    <Routes><Route path="/r/:token" element={<RequestPage/>}/><Route path="*" element={<RequestPage/>}/></Routes>
  </Suspense>;
  return <SignedIn connect={connect}/>;
}

function SignedIn({ connect }: OptionalCollab) {
  const location = useLocation();
  const viewer = useResource("viewer", c => c.viewer());
  const session = useRef<string | null>(null);
  const identity = viewer.data && JSON.stringify([viewer.data.person.id, viewer.data.workspace.id]);
  if (identity && !session.current) session.current = identity;
  const switched = identity && session.current !== identity;
  useEffect(() => { if (switched) window.location.reload(); }, [switched]);
  const redirect = viewer.error?.code === "unauthenticated";
  useEffect(() => {
    if (redirect) window.location.assign("/auth/login?return_to=" + encodeURIComponent(safeReturnPath(location.pathname + location.search)));
  }, [redirect, location.pathname, location.search]);
  if (switched || redirect || viewer.status === "loading") return <Opening/>;
  if (viewer.error && (!viewer.data || viewer.error.code !== "unavailable")) return <main className="workspace-loading">
    <ErrorState error={viewer.error} onRetry={viewer.reload}/>
    <a className="orbit-button" data-variant="outline" href={ISSUER + "/connect"}>Open Accounts</a>
  </main>;
  const me = viewer.data;
  if (!me?.workspace.id) return <main className="workspace-loading">
    <Empty title="Choose a workspace" action={<a className="orbit-button" href={ISSUER + "/connect"}>Choose in Accounts</a>}>
      Sign in to the workspace you want to use with Admetos.
    </Empty>
  </main>;
  const content = <Workspace viewer={me}/>;
  return connect ? <CollabRoot person={me.person} connect={connect}>{content}</CollabRoot> : content;
}

function Workspace({ viewer }: { viewer: Viewer }) {
  const location = useLocation();
  const setup = useResource("setup", c => c.setup());
  if (setup.status === "loading") return <Opening/>;
  if (!setup.data || (setup.error && setup.error.code !== "unavailable")) return <main className="workspace-loading">
    {setup.error && <ErrorState error={setup.error} onRetry={setup.reload}/>}
    <a className="orbit-button" data-variant="outline" href={ISSUER + "/connect"}>Choose a workspace in Accounts</a>
  </main>;
  const current = setup.data;
  const workspace = { ...viewer.workspace, ...current.workspace, name: current.workspaceName || viewer.workspace.name };
  const manager = workspace.role !== "member";
  if (location.pathname === "/welcome" && !manager) return <Navigate to="/" replace/>;
  return <Shell viewer={{ ...viewer, workspace }} setup={current}>
    {setup.error && <p className="workspace-offline" role="status">Workspace settings may be out of date. <button type="button" onClick={setup.reload}>Refresh</button></p>}
    <Suspense fallback={<Opening/>}>
      <Routes>
        <Route path="/" element={<HomePage/>}/>
        <Route path="/mcp" element={<McpPage/>}/>
        <Route path="/connect" element={<Navigate to={"/mcp" + location.search} replace/>}/>
        <Route path="/apps" element={<AppsPage/>}/>
        <Route path="/agents" element={<AgentsPage/>}/>
        <Route path="/agents/:id" element={<AgentsPage/>}/>
        <Route path="/work" element={<WorkPage/>}/>
        <Route path="/chat" element={<AgentsPage/>}/>
        <Route path="/chat/:id" element={<AgentsPage/>}/>
        <Route path="/drive" element={current.driveEnabled === false ? <NotFound/> : <DrivePage/>}/>
        <Route path="/connections" element={current.services?.connections === false ? <Navigate to="/apps" replace/> : <ConnectionsPage/>}/>
        <Route path="/governance" element={<GovernancePage/>}/>
        <Route path="/governance/:section" element={<GovernancePage/>}/>
        <Route path="/billing" element={<BillingPage/>}/>
        <Route path="/org" element={<OrgPage/>}/>
        <Route path="/welcome" element={<WelcomePage/>}/>
        <Route path="/l/*" element={<DeepLink/>}/>
        <Route path="*" element={<NotFound/>}/>
      </Routes>
    </Suspense>
  </Shell>;
}
