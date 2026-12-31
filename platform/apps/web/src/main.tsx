// The composition root: the only file that chooses adapters. Production reads live surfaces through the
// app's Worker and refuses pending ones; a preview (`?scenario=new|solo|org`, never in a production build)
// and tests use the fake. No vendor SDK, token or platform origin appears below this file.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useLocation } from "react-router";
import { App } from "./app";
import type { Scenario } from "./client/fake";
import { httpClient } from "./client/http";
import { collabClient, httpTransport, probeCollab } from "./client/collab";
import { liveFeed, sseConnector, workerStreamUrl } from "./client/collab-live";
import { composeClient } from "./client/port";
import { memoryFeed, streamFeed } from "./client/realtime";
import { TunedTokens } from "./components/tuned-tokens";
import { CollabRoot } from "./lib/collab";
import { DataProvider } from "./lib/data";
import { pinClock } from "./lib/format";
import { startSquircles } from "./lib/squircles";
import { applyTheme } from "./lib/theme";
import { TuningRoot } from "./lib/tuning";
import "./styles.css";
import "./lib/feedback/floor.css";

applyTheme();
startSquircles();

// Previews only (dev, or a `vite build --mode fixtures` screenshot build; never a production build):
// `?scenario=` picks the fixtures, `&fail` shows every error state, `&pending` shows what production shows
// before a surface's backend lands. Setting `window.__admetosFail = true` after the first screen loads makes every
// later call refuse, so a check can reach a write on loaded data and see whether the screen admits the refusal.
const preview = import.meta.env.DEV || import.meta.env.MODE === "fixtures" ? new URLSearchParams(location.search) : null;
const scenario = (preview?.get("scenario") as Scenario | null) ?? null;
// The fixtures are their own chunk, fetched only by a preview.
const fixtures = scenario ? await import("./client/fake") : null;
const fake = scenario && fixtures ? fixtures.fakeClient(scenario, { latencyMs: 280, fail: () => preview?.has("fail") === true || (window as { __admetosFail?: boolean }).__admetosFail === true }) : null;
if (fixtures) pinClock(fixtures.FAKE_NOW);
// A document stays in one authorization. Another tab can change the shared
// browser session. Never replay the old tab's action in the next workspace.
let context: string | null = null;
const scopedFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  if (context) headers.set("x-admetos-context", context);
  const res = await fetch(input, { ...init, headers });
  const next = res.headers.get("x-admetos-context");
  if (res.headers.has("x-admetos-changed") || (context && next && context !== next)) {
    window.location.replace(import.meta.env.BASE_URL);
    throw new Error("Workspace changed");
  }
  if (next) context = next;
  return res;
};
const client = fake ? (preview?.has("pending") ? composeClient(fake, null) : fake) : composeClient(httpClient(scopedFetch), import.meta.env.MODE === "files-test" ? httpClient(scopedFetch) : null);
const feed = fake ? memoryFeed() : streamFeed({ streamUrl: () => scopedFetch("/api/realtime", { method: "POST", credentials: "same-origin" }).then((r) => (r.ok ? r.json().then((j: { url?: string }) => j.url ?? null) : null)) });
// Collaboration: in a preview the collab service runs in the page over memory (loaded only then); in
// production it is reached through the Worker and stays off when the Worker has no collab binding.
const connectCollab = scenario
  ? async (me: { id: string; name: string }) => {
      if (preview?.has("pending")) return null;
      const { memoryCollab } = await import("./client/collab-memory");
      const mc = memoryCollab({ me, scenario });
      // Screenshot scripts act as someone else in the preview (a comment arriving live); never in production.
      (globalThis as { __previewCollab?: typeof mc }).__previewCollab = mc;
      return collabClient(mc.transport, me.id, { live: liveFeed(mc.live(mc.transport)) });
    }
  : (me: { id: string; name: string }) => {
      const f = scopedFetch;
      return probeCollab(httpTransport(f), me.id, { live: liveFeed(sseConnector({ streamUrl: workerStreamUrl(f) })) });
    };

// Public Files links must not open a member session, subscribe to workspace
// updates or use cached account data, even when the visitor is signed in.
function RouteData() {
  const { pathname } = useLocation();
  if (pathname.startsWith("/r/")) return <DataProvider key="public" client={client}><App /></DataProvider>;
  return (
    <DataProvider key="account" client={client} feed={feed}>
      <CollabRoot connect={connectCollab}>
        <App />
      </CollabRoot>
    </DataProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TunedTokens />
    {/* The live tuning panel in development; nothing at all in a build (lib/tuning). */}
    <TuningRoot />
    <BrowserRouter basename={location.pathname.startsWith("/r/") ? "/" : import.meta.env.BASE_URL.replace(/\/$/, "") || "/"}>
      <RouteData />
    </BrowserRouter>
  </StrictMode>,
);
