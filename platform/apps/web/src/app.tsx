import { Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { DotLoader } from "./apollo";
import { Discussion } from "./components/collab";
import { PageHeader } from "./components/page";
import { identity, workspacePage } from "./lib/dashboard";
import { Empty, ErrorState } from "./components/ui";
import { chunk } from "./lib/chunk";
import { useResource } from "./lib/data";
import { accountsUrl, destinationFor, safeReturnPath } from "./lib/links";
import { Shell, useShell } from "./shell";
import { GroupSkeleton } from "./components/group-list";

const HomePage = chunk(() => import("./pages/home"), "HomePage");
const WorkPage = chunk(() => import("./pages/work"), "WorkPage");
const DrivePage = chunk(() => import("./pages/drive"), "DrivePage");
const ConnectionsPage = chunk(() => import("./pages/connections"), "ConnectionsPage");
const GovernancePage = chunk(() => import("./pages/governance"), "GovernancePage");
const BillingPage = chunk(() => import("./pages/billing"), "BillingPage");
const OrgPage = chunk(() => import("./pages/org"), "OrgPage");
const WelcomePage = chunk(() => import("./pages/welcome"), "WelcomePage");
const RequestPage = chunk(() => import("./pages/request"), "RequestPage");

const SCREENS = [HomePage, WorkPage, DrivePage, ConnectionsPage, GovernancePage, BillingPage, OrgPage, WelcomePage, RequestPage];

/** Fetches every screen's chunk and the discussion's; the app calls it when the browser is idle, tests before rendering. */
export const preloadScreens = () => Promise.all([...SCREENS, Discussion].map((s) => s.preload()));

const TITLES: Record<string, string> = { agents: "Agents", work: "Work", chat: "Chat", drive: "Drive", connections: "Connections", governance: "Approvals", billing: "Billing", org: "Members" };

/** While a screen's chunk loads: its header and the loading rows, in the geometry the screen will have. */
function ScreenLoading() {
  const location = useLocation();
  const title = TITLES[location.pathname.split("/")[1] ?? ""] ?? "";
  return (
    <>
      <PageHeader title={title} />
      <GroupSkeleton rows={8} />
    </>
  );
}

function usePreloadWhenIdle() {
  useEffect(() => {
    const idle = (globalThis as { requestIdleCallback?: (f: () => void) => number }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 1200));
    idle(() => void preloadScreens().catch(() => undefined));
  }, []);
}

/** A signed-out visitor goes to sign-in and comes back to the page they asked for. */
function useSignInRedirect(out: boolean) {
  const location = useLocation();
  useEffect(() => {
    if (out) window.location.assign(`/auth/login?return_to=${encodeURIComponent(safeReturnPath(location.pathname + location.search))}`);
  }, [out, location.pathname, location.search]);
}

/** /l/<urn>: a platform object opens here; anything else is handed to the Accounts resolver. */
function DeepLink() {
  const location = useLocation();
  let urn = "";
  try { urn = decodeURIComponent(location.pathname.slice(3)); } catch { /* invalid record link */ }
  const dest = destinationFor(urn);
  useEffect(() => {
    if (dest.kind === "product") window.location.replace(dest.href);
  }, [dest]);
  if (dest.kind === "app") return <Navigate to={dest.path} replace />;
  if (dest.kind === "invalid") return <NotFound />;
  return null;
}

function NotFound() {
  return (
    <>
      <PageHeader title="Not found" />
      <Empty title="Nothing here">This page does not exist, or the link is from another workspace.</Empty>
    </>
  );
}

// Full-document handoffs keep grants, votes and credentials with their owning service.
function WorkspaceDocument({kind}:{kind:"agents"|"approvals"|"chat"|"cards"|"products"|"rules"}) {
  const {viewer} = useShell();
  const location = useLocation();
  const ws = viewer!.workspace;
  const params = new URLSearchParams(location.search);
  const approval = params.get("approval");
  const agent = location.pathname.split("/")[2];
  let href: string;
  switch(kind) {
    case "chat": href = identity + "/messaging"; break;
    case "cards": href = accountsUrl(ws, "cards"); break;
    case "rules": href = ws.role === "member" ? workspacePage(ws.slug,"agents") : accountsUrl(ws,"members") + "/autonomy"; break;
    case "approvals":
      href = approval && /^[a-zA-Z0-9_-]{1,200}$/.test(approval) ?
        accountsUrl(ws,"approvals") + "/" + encodeURIComponent(approval) : workspacePage(ws.slug,"approvals");
      break;
    case "agents":
      href = workspacePage(ws.slug,"agents") + (agent && /^[a-zA-Z0-9_-]{1,200}$/.test(agent) ? "&agent=" + encodeURIComponent(agent) : "");
      break;
    default: href = workspacePage(ws.slug,"products");
  }
  useEffect(() => {
    const target = new URL(href,window.location.href);
    if (target.href !== window.location.href) window.location.replace(target);
  }, [href]);
  return <div className="document-link"><a href={href}>Continue to {kind === "chat" ? "messaging" : kind === "rules" ? "agent permissions" : kind}</a></div>;
}

// Public file requests never mount the authenticated shell.
export function App() {
  const location = useLocation();
  if (location.pathname.startsWith("/r/"))
    return (
      <Suspense fallback={<main className="min-h-svh" />}>
        <Routes>
          <Route path="/r/:token" element={<RequestPage />} />
        </Routes>
      </Suspense>
    );
  return <SignedIn />;
}

function SignedIn() {
  const location = useLocation();
  const viewer = useResource("viewer", (c) => c.viewer());
  const signedOut = viewer.error?.code === "unauthenticated";
  useSignInRedirect(signedOut);
  usePreloadWhenIdle();
  if (signedOut) return null;
  if (viewer.status === "error") return <main className="ws-center"><ErrorState error={viewer.error} onRetry={viewer.reload}/></main>;
  const loading = <main className="ws-center" role="status"><DotLoader pattern="Orbit"/><span>Opening workspace…</span></main>;
  if (viewer.status === "loading") return loading;
  if (location.pathname === "/welcome" && viewer.data.workspace.role === "member") return <Navigate to="/" replace/>;
  if (location.pathname === "/welcome") return <Suspense fallback={loading}><WelcomePage/></Suspense>;
  const admin = viewer.data.workspace.role !== "member";
  const query = new URLSearchParams(location.search);
  return <Shell>
    <Suspense fallback={<ScreenLoading/>}>
      <Routes>
        <Route path="/" element={query.has("approval") ? <WorkspaceDocument kind="approvals"/> : <HomePage/>}/>
        <Route path="/agents/*" element={<WorkspaceDocument kind="agents"/>}/>
        <Route path="/products" element={<WorkspaceDocument kind="products"/>}/>
        <Route path="/approvals" element={<WorkspaceDocument kind="approvals"/>}/>
        <Route path="/work" element={<WorkPage/>}/>
        <Route path="/chat/*" element={<WorkspaceDocument kind="chat"/>}/>
        <Route path="/drive" element={<DrivePage/>}/>
        <Route path="/connections" element={<ConnectionsPage/>}/>
        <Route path="/governance" element={<WorkspaceDocument kind="approvals"/>}/>
        <Route path="/governance/audit" element={admin ? <GovernancePage/> : <NotFound/>}/>
        <Route path="/governance/rules" element={<WorkspaceDocument kind="rules"/>}/>
        <Route path="/governance/mandates" element={<WorkspaceDocument kind="rules"/>}/>
        <Route path="/billing" element={!admin ? <NotFound/> : query.has("card") ? <WorkspaceDocument kind="cards"/> : <BillingPage/>}/>
        <Route path="/org" element={<OrgPage/>}/>
        <Route path="/l/*" element={<DeepLink/>}/>
        <Route path="*" element={<NotFound/>}/>
      </Routes>
    </Suspense>
  </Shell>;
}
