// The composition root: the only file that chooses adapters. Production reads live surfaces through the
// app's Worker and refuses pending ones; a preview (`?scenario=new|solo|org`, never in a production build)
// and tests use the fake. No vendor SDK, token or platform origin appears below this file.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./app";
import { FAKE_NOW, fakeClient, type Scenario } from "./client/fake";
import { httpClient } from "./client/http";
import { composeClient } from "./client/port";
import { memoryFeed, streamFeed } from "./client/realtime";
import { DataProvider } from "./lib/data";
import { pinClock } from "./lib/format";
import { startSquircles } from "./lib/squircles";
import { applyTheme } from "./lib/theme";
import "./styles.css";

applyTheme();
startSquircles();

// Previews only (dev, or a `vite build --mode fixtures` screenshot build; never a production build):
// `?scenario=` picks the fixtures, `&fail` shows every error state, `&pending` shows what production shows
// before a surface's backend lands.
const preview = import.meta.env.DEV || import.meta.env.MODE === "fixtures" ? new URLSearchParams(location.search) : null;
const scenario = (preview?.get("scenario") as Scenario | null) ?? null;
const fake = scenario ? fakeClient(scenario, { latencyMs: 280, fail: preview?.has("fail") ?? false }) : null;
if (fake) pinClock(FAKE_NOW);
const client = fake ? (preview?.has("pending") ? composeClient(fake, null) : fake) : composeClient(httpClient(), null);
const feed = fake ? memoryFeed() : streamFeed({ streamUrl: () => fetch("/api/realtime", { method: "POST", credentials: "same-origin" }).then((r) => (r.ok ? r.json().then((j: { url?: string }) => j.url ?? null) : null)) });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <DataProvider client={client} feed={feed}>
        <App />
      </DataProvider>
    </BrowserRouter>
  </StrictMode>,
);
