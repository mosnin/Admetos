import { MCP_AUDIENCE, type AppManifest } from "@admetos/contracts";
import { checkManifest, signWebhook } from "@admetos/sdk";
import { createEvent } from "@admetos/sdk";
import { mockIssuer, TEST_ORG, type MockIssuer } from "./issuer.js";

export { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "./issuer.js";

/**
 * The offline conformance suite. An app passes it before it can be listed.
 * Each check is a named, independent assertion so a failure says exactly what
 * to fix. The app supplies adapters; the suite supplies hostile inputs.
 */
export interface AppUnderTest {
  manifest: unknown;
  /** Resolve true if the app accepts this bearer token for a protected call. */
  acceptsToken?: (token: string) => Promise<boolean>;
  /**
   * Resolve true if the app accepts this token on a call only people may make.
   * Defaults to `acceptsToken` when the manifest declares no `auth.agents`: an
   * app that accepts no agents must refuse agent tokens everywhere.
   */
  acceptsPersonToken?: (token: string) => Promise<boolean>;
  /** Resolve true if the app accepts this agent token on a call agents may make (apps that declare `auth.agents`). */
  acceptsAgentToken?: (token: string) => Promise<boolean>;
  /** Hand a webhook delivery to the app; resolve its HTTP status. */
  receiveWebhook?: (body: string, headers: Record<string, string>) => Promise<number>;
  /** Hand a back-channel logout token to the app; resolve its HTTP status. */
  receiveLogout?: (logoutToken: string) => Promise<number>;
  /** Secret the app uses to verify webhooks in this run. */
  webhookSecret?: string;
}

export interface CheckResult {
  id: string;
  ok: boolean;
  detail?: string;
}

type Check = { id: string; needs: (keyof AppUnderTest)[]; when?: (m: AppManifest) => boolean; run(app: AppUnderTest, iss: MockIssuer, appId: string): Promise<string | null> };

type TokenAdapter = "acceptsToken" | "acceptsPersonToken" | "acceptsAgentToken";

const expectToken = (want: boolean, make: (iss: MockIssuer, appId: string) => Promise<string>, adapter: TokenAdapter = "acceptsToken"): Check["run"] =>
  async (app, iss, appId) => {
    const got = await app[adapter]!(await make(iss, appId));
    return got === want ? null : want ? "valid token was refused" : "token was accepted but must be refused";
  };

const CHECKS: Check[] = [
  { id: "token.valid-accepted", needs: ["acceptsToken"], run: expectToken(true, (i, a) => i.accessToken({ audience: a })) },
  { id: "token.expired-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, expiresIn: Math.floor(Date.now() / 1000) - 120 })) },
  { id: "token.wrong-audience-refused", needs: ["acceptsToken"], run: expectToken(false, (i) => i.accessToken({ audience: "some-other-app" })) },
  { id: "token.wrong-issuer-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, issuer: "https://accounts.evil.example" })) },
  { id: "token.missing-org-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, org: null })) },
  { id: "token.id-token-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, typ: "JWT" })) },
  {
    id: "token.unsigned-refused",
    needs: ["acceptsToken"],
    run: expectToken(false, async (i, a) => {
      const [, payload] = (await i.accessToken({ audience: a })).split(".");
      const header = btoa(JSON.stringify({ alg: "none", typ: "at+jwt" })).replace(/=+$/, "");
      return `${header}.${payload}.`;
    }),
  },
  { id: "token.agent-refused-for-people", needs: ["acceptsPersonToken"], run: expectToken(false, (i, a) => i.agentToken({ audience: a }), "acceptsPersonToken") },
  { id: "token.agent-valid-accepted", needs: ["acceptsAgentToken"], run: expectToken(true, (i, a) => i.agentToken({ audience: a }), "acceptsAgentToken") },
  {
    id: "token.agent-person-token-refused",
    needs: ["acceptsAgentToken"],
    run: expectToken(false, (i, a) => i.accessToken({ audience: a }), "acceptsAgentToken"),
  },
  {
    // The gateway's token is for the gateway alone; an app takes only the exchanged token for its own audience (ADR 0012).
    id: "mcp.gateway-token-refused",
    needs: ["acceptsToken"],
    when: (m) => m.mcp !== undefined,
    run: expectToken(false, (i) => i.accessToken({ audience: MCP_AUDIENCE })),
  },
  {
    id: "webhook.signed-accepted",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app) {
      const body = JSON.stringify(sampleEvent());
      const status = await app.receiveWebhook!(body, { "admetos-signature": await signWebhook(app.webhookSecret!, body), "content-type": "application/json" });
      return status >= 200 && status < 300 ? null : `signed delivery got ${status}`;
    },
  },
  {
    id: "webhook.unsigned-refused",
    needs: ["receiveWebhook"],
    async run(app) {
      const status = await app.receiveWebhook!(JSON.stringify(sampleEvent()), { "content-type": "application/json" });
      return status >= 400 ? null : `unsigned delivery got ${status}`;
    },
  },
  {
    id: "webhook.tampered-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app) {
      const body = JSON.stringify(sampleEvent());
      const header = await signWebhook(app.webhookSecret!, body);
      const status = await app.receiveWebhook!(body.replace("task", "tusk"), { "admetos-signature": header, "content-type": "application/json" });
      return status >= 400 ? null : `tampered delivery got ${status}`;
    },
  },
  {
    id: "webhook.stale-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app) {
      const body = JSON.stringify(sampleEvent());
      const header = await signWebhook(app.webhookSecret!, body, Math.floor(Date.now() / 1000) - 3600);
      const status = await app.receiveWebhook!(body, { "admetos-signature": header, "content-type": "application/json" });
      return status >= 400 ? null : `replayed delivery got ${status}`;
    },
  },
  {
    id: "logout.backchannel-accepted",
    needs: ["receiveLogout"],
    async run(app, iss, appId) {
      const status = await app.receiveLogout!(await iss.logoutToken({ audience: appId, sid: "sess_test" }));
      return status === 200 || status === 204 ? null : `logout got ${status}`;
    },
  },
];

function sampleEvent() {
  return createEvent({ source: "adm://conformance", type: "com.admetos.conformance.task.created", orgid: TEST_ORG.id, actortype: "system", actorid: "conformance", data: { task: "t1" } });
}

export async function runConformance(app: AppUnderTest, opts: { issuer?: MockIssuer } = {}): Promise<{ ok: boolean; results: CheckResult[] }> {
  const results: CheckResult[] = [];
  const manifest = checkManifest(app.manifest);
  results.push(manifest.ok ? { id: "manifest.valid", ok: true } : { id: "manifest.valid", ok: false, detail: manifest.problems.join("; ") });
  if (!manifest.ok) return { ok: false, results };

  const iss = opts.issuer ?? (await mockIssuer());
  const appId = manifest.manifest.id;
  const subject: AppUnderTest = { ...app, acceptsPersonToken: app.acceptsPersonToken ?? (manifest.manifest.auth.agents ? undefined : app.acceptsToken) };
  for (const check of CHECKS) {
    if (check.needs.some((k) => subject[k] === undefined) || (check.when && !check.when(manifest.manifest))) continue;
    try {
      const problem = await check.run(subject, iss, appId);
      results.push(problem ? { id: check.id, ok: false, detail: problem } : { id: check.id, ok: true });
    } catch (err) {
      results.push({ id: check.id, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  if (manifest.manifest.auth.backchannelLogoutUri && !app.receiveLogout) {
    results.push({ id: "logout.backchannel-accepted", ok: false, detail: "manifest declares backchannelLogoutUri but no receiveLogout adapter was supplied" });
  }
  return { ok: results.every((r) => r.ok), results };
}
