// Routes. Navigation never animates (motion policy); a route change swaps the card's contents in place.
// Each screen is its own chunk, so the first load carries the shell and nothing else; the rest are fetched
// while the browser is idle, and a screen that is not there yet draws the shell's loading rows meanwhile.
import { Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { consumePreloaderFlag } from "./components/preloader/flag";
import { PostSignInPreloader, usePreloaderTiming } from "./components/preloader/PostSignInPreloader";
import { setVeiled } from "./components/preloader/veil";
import { Discussion } from "./components/collab";
import { PageHeader } from "./components/page";
import { dashboardPilot } from "./lib/dashboard";
import { Empty, ErrorState } from "./components/ui";
import { chunk } from "./lib/chunk";
import { useResource } from "./lib/data";
import { destinationFor, safeReturnPath } from "./lib/links";
import { Feedback, useArrival } from "./lib/feedback/react";
import { Shell, useShell } from "./shell";
import { OfflineProvider } from "./components/offline-provider";
import { FileTransferProvider } from "./components/file-transfers";
import { GroupSkeleton } from "./components/group-list";

const HomePage = chunk(() => import("./pages/home"), "HomePage");
const AgentsPage = chunk(() => import("./pages/agents"), "AgentsPage");
const AgentPage = chunk(() => import("./pages/agents"), "AgentPage");
const WorkPage = chunk(() => import("./pages/work"), "WorkPage");
const ChatListPage = chunk(() => import("./pages/chat"), "ChatListPage");
const ChatThreadPage = chunk(() => import("./pages/chat"), "ChatThreadPage");
const DrivePage = chunk(() => import("./pages/drive"), "DrivePage");
// Keep the Files chunk wrapper stable when only the query changes. On a
// cold load, rendering its resolved component in place of the lazy child
// can remount the panel on the very first open and lose the folder order.
const filesScreen = <DrivePage />;
const ConnectionsPage = chunk(() => import("./pages/connections"), "ConnectionsPage");
const GovernancePage = chunk(() => import("./pages/governance"), "GovernancePage");
const BillingPage = chunk(() => import("./pages/billing"), "BillingPage");
const OrgPage = chunk(() => import("./pages/org"), "OrgPage");
const WelcomePage = chunk(() => import("./pages/welcome"), "WelcomePage");
const RequestPage = chunk(() => import("./pages/request"), "RequestPage");

const SCREENS = [HomePage, AgentsPage, AgentPage, WorkPage, ChatListPage, ChatThreadPage, DrivePage, ConnectionsPage, GovernancePage, BillingPage, OrgPage, WelcomePage, RequestPage];

/** Fetches every screen's chunk and the discussion's; the app calls it when the browser is idle, tests before rendering. */
export const preloadScreens = () => Promise.all([...SCREENS, Discussion].map((s) => s.preload()));

const TITLES: Record<string, string> = { agents: "Agents", work: "Work", chat: "Chat", files: "Files", drive: "Files", connections: "Connections", governance: "Approvals", billing: "Billing", org: "Members" };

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
  const urn = decodeURIComponent(location.pathname.slice(3));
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

/** A file request's link (/r/<token>) needs no account: it draws without the shell, sign-in or the preloader. */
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
  return <><Feedback /><SignedIn /></>;
}

function SignedIn() {
  const location = useLocation();
  const viewer = useResource("viewer", (c) => c.viewer());
  const signedOut = viewer.error?.code === "unauthenticated";
  useSignInRedirect(signedOut);
  useArrival(location.pathname, viewer.status === "ready" && !signedOut);
  // Ordinary sign in has its own preloader. Completed setup uses the wave.
  const [preload, setPreload] = useState(() => {
    const play = consumePreloaderFlag();
    setVeiled(play); // before any dialog's first effect runs
    return play;
  });
  usePreloadWhenIdle();
  const preloaderTiming = usePreloaderTiming(() => setPreload(true));
  useEffect(() => {
    if (location.pathname !== "/welcome" && consumePreloaderFlag()) setPreload(true);
  }, [location.pathname]);
  // Dialogs wait while the preloader plays: the top layer would put them over it.
  useEffect(() => setVeiled(preload), [preload]);
  // Bind requests to this document's workspace before mounting any private screen.
  if (signedOut) return null;
  if (dashboardPilot && viewer.status === "error") return <ErrorState error={viewer.error} onRetry={viewer.reload} />;
  const waiting = dashboardPilot && viewer.status === "loading";
  if (location.pathname === "/welcome")
    return (
      <>
        {!waiting && <Suspense fallback={<main className="min-h-dvh bg-canvas" />}>
          <WelcomePage />
        </Suspense>}
      </>
    );
  return (
    <>
      {preload ? <PostSignInPreloader play timing={preloaderTiming} ready={viewer.status !== "loading"} name={viewer.status === "ready" ? viewer.data.workspace.name : ""} onDone={() => setPreload(false)} /> : null}
      {!waiting && <Shell>
        <FileTransferProvider>
          <OfflineProvider>
          <Suspense fallback={<ScreenLoading />}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/agents" element={<AgentsPage />} />
              <Route path="/agents/:id" element={<AgentPage />} />
              <Route path="/work" element={<WorkPage />} />
              <Route path="/chat" element={<ChatListPage />} />
              <Route path="/chat/:id" element={<ChatThreadPage />} />
              <Route path="/files" element={filesScreen} />
              <Route path="/drive" element={filesScreen} />
              <Route path="/connections" element={<ConnectionsPage />} />
              <Route path="/governance" element={<GovernancePage />} />
              <Route path="/governance/:section" element={<GovernancePage />} />
              <Route path="/billing" element={<BillingPage />} />
              <Route path="/org" element={<OrgPage />} />
              <Route path="/l/*" element={<DeepLink />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          </OfflineProvider>
        </FileTransferProvider>
      </Shell>}
    </>
  );
}
