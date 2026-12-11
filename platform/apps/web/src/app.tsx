// Routes. Navigation never animates (motion policy); a route change swaps the card's contents in place.
import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { consumePreloaderFlag } from "./components/preloader/flag";
import { PostSignInPreloader } from "./components/preloader/PostSignInPreloader";
import { EmptyState, ViewHeader } from "./components/ui";
import { useResource } from "./lib/data";
import { destinationFor, safeReturnPath } from "./lib/links";
import { AgentPage, AgentsPage } from "./pages/agents";
import { BillingPage } from "./pages/billing";
import { ChatListPage, ChatThreadPage } from "./pages/chat";
import { ConnectionsPage } from "./pages/connections";
import { DrivePage } from "./pages/drive";
import { GovernancePage } from "./pages/governance";
import { HomePage } from "./pages/home";
import { OrgPage } from "./pages/org";
import { WelcomePage } from "./pages/welcome";
import { WorkPage } from "./pages/work";
import { Shell, useShell } from "./shell";

/** A signed-out visitor goes to sign-in and comes back to the page they asked for. */
function SignInGate() {
  const viewer = useResource("viewer", (c) => c.viewer());
  const location = useLocation();
  const out = viewer.status === "error" && viewer.error.code === "unauthenticated";
  useEffect(() => {
    if (out) window.location.assign(`/auth/login?return_to=${encodeURIComponent(safeReturnPath(location.pathname + location.search))}`);
  }, [out, location.pathname, location.search]);
  return null;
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
  const { openNav } = useShell();
  return (
    <>
      <ViewHeader title="Not found" onMenu={openNav} />
      <EmptyState title="Nothing here" line="This page does not exist, or the link is from another workspace." />
    </>
  );
}

export function App() {
  const location = useLocation();
  const viewer = useResource("viewer", (c) => c.viewer());
  // The preloader plays once after sign-in, and once when setup hands over to the dashboard.
  const [preload, setPreload] = useState(consumePreloaderFlag);
  useEffect(() => {
    if (location.pathname !== "/welcome" && consumePreloaderFlag()) setPreload(true);
  }, [location.pathname]);
  if (location.pathname === "/welcome")
    return (
      <>
        <SignInGate />
        <WelcomePage />
      </>
    );
  return (
    <>
      {preload ? <PostSignInPreloader play ready={viewer.status !== "loading"} name={viewer.status === "ready" ? viewer.data.workspace.name : ""} onDone={() => setPreload(false)} /> : null}
      <Shell>
        <SignInGate />
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/agents/:id" element={<AgentPage />} />
          <Route path="/work" element={<WorkPage />} />
          <Route path="/chat" element={<ChatListPage />} />
          <Route path="/chat/:id" element={<ChatThreadPage />} />
          <Route path="/drive" element={<DrivePage />} />
          <Route path="/connections" element={<ConnectionsPage />} />
          <Route path="/governance" element={<GovernancePage />} />
          <Route path="/governance/:section" element={<GovernancePage />} />
          <Route path="/billing" element={<BillingPage />} />
          <Route path="/org" element={<OrgPage />} />
          <Route path="/l/*" element={<DeepLink />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Shell>
    </>
  );
}
