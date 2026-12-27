import { AppManifest, CONNECTIONS_CATALOG } from "@admetos/contracts";
import { collabProduct } from "../../apps/collab/src/mcp.js";
import { billingProduct } from "../../apps/billing/src/mcp.js";
import { DEFAULT_BILLING_LIMITS } from "../../apps/billing/src/limits.js";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { testD1 } from "../../apps/billing/test/d1.js";
import { listedTools as candor } from "../../apps/candor/src/tools.js";
import { listTools as cards } from "../../apps/cards/src/mcp.js";
import { listTools as drive } from "../../apps/drive/src/mcp.js";
import { listedToolkit } from "../../apps/connections/src/mcp.js";
import { providerShapes } from "../../apps/connections/src/mcp-schemas.js";
import { connectionsManifest } from "../../apps/connections/src/manifest.js";
import { harness as connections } from "../../apps/connections/test/harness.js";
import { listTools as messaging } from "../../apps/messaging/src/mcp.js";
import { messagingManifest } from "../../apps/messaging/src/manifest.js";
import { listTools as research } from "../../apps/research/src/mcp.js";
import cardsManifest from "../../apps/cards/admetos.app.json";
import driveManifest from "../../apps/drive/admetos.app.json";
import candorManifest from "../../apps/candor/admetos-app.json";
import researchManifest from "../../apps/research/admetos-app.json";

// The rendering functions construct the full union of native product listings.
// This is intentionally independent of role, connection grants and wallet
// state. The live product test exercises a real, narrower set of principals.
export async function listingFixtures() {
  const rooms = collabProduct({ db: testD1().d1, limiter: memoryLimiter() });
  const finance = billingProduct({ db: testD1().d1, limits: DEFAULT_BILLING_LIMITS, limiter: memoryLimiter() });
  const { core } = connections();
  const toolkits = await Promise.all(CONNECTIONS_CATALOG.map(async k => {
    const direct = k.via === "direct";
    return listedToolkit(k, direct, direct ? new Map() : await providerShapes(core, k));
  }));
  const messages = messagingManifest("https://messaging.admetos.org");
  return new Map<string, [unknown, unknown]>([
    ["billing", [finance.manifest, finance.catalog.tools.map(t => t.wire)]],
    ["collab", [rooms.manifest, rooms.catalog.tools.map(t => t.wire)]],
    ["cards", [cardsManifest, cards()]],
    ["candor", [candorManifest, candor()]],
    ["connections", [connectionsManifest("https://connections.admetos.org"), toolkits.flat()]],
    ["drive", [driveManifest, drive()]],
    ["messaging", [messages, messaging({ agent: "agt_test", orgId: "org_acme", scopes: AppManifest.parse(messages).auth.scopes })]],
    ["research", [researchManifest, research(researchManifest.auth.scopes)]],
  ]);
}
