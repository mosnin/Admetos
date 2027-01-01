import {agentCommands,RefusedCommand} from "./cloud-agents.js";
import {AgentsApiError} from "@admetos/sdk/agents";
import {AGENT_LAYER_APP as CLOUD_AGENTS, WEB_APP, WorkspaceAudit} from "@admetos/contracts";
import {companyPage,companyView,privateHeaders} from "./company.js";
import {integrations,InvalidIntegration} from "./company-integrations.js";
import { openLibrary, libraryView } from "./library.js";
import { handleLibrary, metadata, permissions } from "./library-mcp.js";
import { downloadBox, pogglePage, type PoggleReader } from "./poggle.js";
import { catalog, chooseProductWorkspace, productPage, productPath } from "./products.js";
import { missionPage } from "./mission.js";
import { dashboard } from "./dashboard.js";
import { signInApps, signInAppsPage, signInManifest, signInPath } from "./sign-in-apps.js";
import { adminConsole, challenge, renewEnrollment, hasProof, grantProof, isPlatformOwner } from "./admin.js";
import { Hono, type Context } from "hono";
import { APIError } from "better-auth/api";
import { constantTimeEqual, generateRandomString, makeSignature } from "better-auth/crypto";
import { z } from "zod";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import {
  ACCOUNTS_EVENT_TYPES,
  AppId,
  CONNECTIONS_CATALOG,
  DRIVE_APP,
  DRIVE_AUDIENCE,
  MCP_AUDIENCE,
  MCP_ORIGIN,
  SetupIntentKey,
  AgentColorInput,
  AGENT_COLORS,
  SETUP_AGENT_NAME_MAX,
  SETUP_NAME_MAX,
  MemberRole,
  MessagingChannel,
  QuietHours,
  accountsUrn,
  catalogToolkit,
  isDirectToolkit,
  grantAllowed,
  granteeKey,
  parseGranteeKey,
  scrubText,
  toolsDigest,
  PersonConnections,
  FileMeetingDay,
  SlackChoiceInput,
  acceptableOrigin,
  type CardsVaultService,
  type Grantee,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { BODY_CAPS, rateLimitedResponse, TripTracker } from "@admetos/sdk/ratelimit";
import { ACTIVITY_LIMIT, ACTIVITY_POLL_MS, ACTIVITY_SCRIPT, liveUrl, readActivity, sourceApp, type ActivityOptions } from "./activity.js";
import { checkManifest, MANIFEST_DOCUMENT_BYTES, parseManifestDocument } from "@admetos/sdk/manifest";
import { isPasswordCompromised } from "better-auth/plugins";
import { BREACHED_PASSWORD, TWO_FACTOR_COOKIE, breachedPasswordCheckOn, isOperator, storedTokenHash, type Auth, type AuthEnv } from "./auth.js";
import type { HumanCheck } from "./turnstile.js";
import { GOOGLE_STEP_SECONDS, GoogleRefused, codeChallenge, googleAuthorizeUrl, googleIdentity, timingSafeEqual, type GoogleConfig, type GoogleRefusal } from "./google.js";
import { appAudience, clientAppMetadata } from "./apps.js";
import { AGENT_STATUS, AgentColorRefused, listOrgAgents, setAgentColor, setAgentStatus } from "./agents.js";
import { isWaiting, approvalsPage, autonomyPage, consoleNotice, decisionPage, type DecisionNames } from "./approvals-pages.js";
import { autonomyPeriod, readAutonomy, readDecision, readDecisions, type AutonomySource } from "./autonomy.js";
import { readWallet, walletPage, type WalletSource } from "./wallet.js";
import { tokenGrant } from "./bus.js";
import { registerCardRoutes } from "./cards.js";
import { appForClient, ManifestRejected, registerAppFromManifest } from "./clients.js";
import { approveDeviceCode, denyDeviceCode, findPendingDeviceCode } from "./device.js";
import { activeInstallation, approveTools, availableProducts, canManageApps, findApp, findInstallation, findOrg, install, InstallationChanged, installationTerms, installedTools, listInstallations, removeInstallation } from "./installations.js";
import { CODE_ATTEMPTS, CODE_TTL_SECONDS, codeMail, invitationMail, type CodePurpose, type Mailer } from "./mailer.js";
import { gatewayResource, isMcpClient, mcpCatalog, Refused, registrationBody, resolveSubject, selfChosenName, verifyGatewayToken } from "./mcp.js";
import {
  assignableRoles,
  findInvitation,
  inviteRefusal,
  isManager,
  isPending,
  isRole,
  leaveRefusal,
  listMembers,
  memberFacts,
  listSessions,
  NOT_MANAGER,
  OWNER_ONLY,
  pendingInvitations,
  removalRefusal,
  roleChangeRefusal,
  type Role,
  workspaceMembers,
} from "./members.js";
import { defaultManifestFetcher, fetchManifestFrom, manifestSummary, readCapped, type ManifestFetcher } from "./operator.js";
import { findOrgClaim, isPersonal, listUserOrgs, namePersonalSpace, resolveOrgHint } from "./org.js";
import {
  accountDeletedPage,
  accountPage,
  andList,
  activityFragment,
  activityPage,
  esc,
  connectionPage,
  connectionsPage,
  type ConnectionRow,
  auditKind,
  auditPage,
  backupCodesPage,
  checkEmailPage,
  codePage,
  ART_APPS,
  consentPage,
  deleteAccountPage,
  deviceConfirmPage,
  deviceDonePage,
  deviceEntryPage,
  errorPage,
  forbiddenPage,
  forgotPage,
  installPage,
  invitePage,
  inviteRefusedPage,
  linkNotFoundPage,
  loginPage as loginPageView,
  messagingPage,
  namePage,
  operatorAgentsPage,
  operatorKeysPage,
  operatorRetireKeyPage,
  operatorAppsPage,
  operatorDonePage,
  operatorReviewPage,
  orgPage,
  passwordPage as passwordPageView,
  resetDonePage,
  resetLinkGonePage,
  resetPage,
  selectOrgPage,
  tooManyPage,
  twoFactorPage,
  twoFactorSetupPage,
} from "./pages.js";
import { fileRecipient } from "./files.js";
import { openersFor, resolveUrn } from "./resolve.js";
import { readSetup, saveSetup, setupCaller, SetupRefused } from "./setup.js";
import { memberRoleCaller, readMemberRole } from "./member-role.js";
import { EXPORTS_MAX, EXPORTS_WINDOW_SECONDS, eraseBlockers, eraseCodeIdentifier, exportAccount, type EraseBlocker } from "./rights.js";
import { currentMembershipVersion, guessLimits, type GuessKind } from "./security.js";
import { AccessKeyRefused, deleteAccessKey, listAccessKeys, mintAccessKey, revokeAccessKey, scopesForPreset } from "./access-keys.js";
import { accessKeysPage } from "./access-keys-page.js";
import { addTeamMember, createTeam, deleteTeam, listTeams, removeTeamMember, renameTeam, teamsOfMember } from "./teams.js";
import { driveRetirements, listSigningKeys, retireSigningKey, retirementProgress, rotateSigningKey } from "./keys.js";
import type { AuditInput } from "./audit.js";
import { drainToolReleases, registrationRevision, type RegisteredWebClient } from "./tool-release.js";
import type { BusPublisher } from "./outbox.js";
import {
  CLEAR_LINK_COOKIE,
  ConnectionsRefused,
  connectionsManager,
  linkCookie,
  linkParams,
  readLinkCookie,
  returnTarget,
  type ConnectionView,
  type ConnectionsOptions,
} from "./connections.js";
import { MessagingRefused, messagingManager, type MessagingOptions } from "./messaging.js";

interface AuthCall {
  status: number;
  json: unknown;
  cookies: string[];
}

/** The redirect target Better Auth hands back to JSON callers, if any. */
function redirectUrl(json: unknown): string | undefined {
  if (json && typeof json === "object" && "url" in json && typeof json.url === "string") return json.url;
  return undefined;
}

/** Better Auth's error code (e.g. `OTP_EXPIRED`), if any. */
function errorCode(json: unknown): string | undefined {
  return json && typeof json === "object" && "code" in json && typeof json.code === "string" ? json.code : undefined;
}

/** Better Auth's organization refusals, in the product's word for an org: workspace (ADR 0015). */
const WORKSPACE_ERRORS: Record<string, string> = {
  ORGANIZATION_ALREADY_EXISTS: "That handle is taken",
  ORGANIZATION_SLUG_ALREADY_TAKEN: "That handle is taken",
  ORGANIZATION_NOT_FOUND: "Workspace not found",
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: "Already a member of this workspace",
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: "Already invited to this workspace",
  USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION: "Not a member of that workspace",
  YOU_ARE_NOT_A_MEMBER_OF_THIS_ORGANIZATION: "Not a member of that workspace",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER: "A workspace needs an owner",
  YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER: "A workspace needs an owner",
  YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS: "You have reached the limit of workspaces",
  ORGANIZATION_MEMBERSHIP_LIMIT_REACHED: "This workspace is full",
  INVITATION_LIMIT_REACHED: "This workspace has too many open invitations",
};

function errorMessage(json: unknown): string {
  const code = errorCode(json);
  if (code && WORKSPACE_ERRORS[code]) return WORKSPACE_ERRORS[code];
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    for (const k of ["message", "error_description", "error"]) if (typeof o[k] === "string") return o[k];
  }
  return "Something went wrong";
}

/** Stands in for this origin while a `next` is parsed, so the answer never depends on the issuer's own URL. */
const NEXT_BASE = "https://next.invalid";

/**
 * A same-origin path to continue to, or undefined. Never another origin. The value is parsed the way
 * a browser parses a Location header (which drops tabs and newlines and reads `\` as `/`, so
 * `/\t/evil.example` would leave), and only the path, query and fragment of a same-origin answer are
 * kept, and only when that answer stays here too. Backslashes and control characters are refused outright.
 */
export function safeNext(value: string | undefined | null): string | undefined {
  if (!value || !value.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(value)) return undefined;
  if (!URL.canParse(value, NEXT_BASE)) return undefined;
  const url = new URL(value, NEXT_BASE);
  if (url.origin !== NEXT_BASE) return undefined;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // Normalizing can leave a network path (`/a/..//evil.example/` becomes `//evil.example/`, and
  // `/a/..//[/` one no URL parser accepts), so the answer is read once more as a browser will read it.
  if (path.startsWith("//") || !URL.canParse(path, NEXT_BASE)) return undefined;
  return new URL(path, NEXT_BASE).origin === NEXT_BASE ? path : undefined;
}

/** Parameters the provider adds when it signs a query for its pages. */
const SIGNED_QUERY_PARAMS = ["sig", "exp", "ba_iat", "ba_pl", "ba_param"];

/**
 * The original authorization request behind a signed page query. Re-entering
 * /oauth2/authorize re-validates everything, so a sign-in that took longer than
 * the signed query lives (minutes: the code, the authenticator, the name) still
 * carries on. Right after signing in, `prompt=login`, `prompt=create` and
 * `max_age` have just been satisfied, so they are dropped rather than sending
 * the person back to /login.
 */
export function resumeAuthorize(oauthQuery: string, opts: { signedIn?: boolean } = {}): string {
  const params = new URLSearchParams(oauthQuery);
  for (const p of SIGNED_QUERY_PARAMS) params.delete(p);
  if (opts.signedIn) {
    params.delete("max_age");
    const prompt = (params.get("prompt") ?? "")
      .split(" ")
      .filter((p) => p && p !== "login" && p !== "create");
    if (prompt.length) params.set("prompt", prompt.join(" "));
    else params.delete("prompt");
  }
  return `/oauth2/authorize?${params.toString()}`;
}

/** The base32 key in an `otpauth://` URI, for typing into an authenticator by hand. */
function totpKey(uri: string): string {
  try {
    return new URL(uri).searchParams.get("secret") ?? "";
  } catch {
    return "";
  }
}

/** A lowercased address, or undefined if it is not one. */
function normalEmail(value: string | undefined): string | undefined {
  const email = (value ?? "").trim().toLowerCase();
  return z.email().safeParse(email).success ? email : undefined;
}

const CODE_FORMAT = /^[0-9]{6}$/;
const BACKUP_CODE_FORMAT = /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/;

export interface AppOptions {
  companyHome?:boolean;
  dashboardFiles?:import("./company").DashboardFiles;
  cloudEvents?:ActivityOptions;
  cloudAgents?:boolean;
  composioKey?:string;
  /** Invitation mail. Code mail goes through Better Auth (auth.ts). */
  mailer: Mailer;
  /** Floor on /forgot response time, so it does not reveal whether a code was sent. */
  forgotFloorMs?: number;
  /** The MCP gateway's public origin (ADR 0012). Defaults to `MCP_ORIGIN`. */
  mcpOrigin?: string;
  /** Where the activity page reads the bus. Absent: the page says activity is unavailable. */
  activity?: ActivityOptions;
  /** The gateway's meters, for the Autonomy report (autonomy.ts). Absent: the page says they are not connected. */
  autonomy?: AutonomySource;
  /** Billing's wallet read, for the Wallet page (wallet.ts). Absent: the page says billing is not connected. */
  wallet?: WalletSource;
  /** The card vault (apps/cards, ADR 0036), over its service binding. Absent: no Cards pages or links. */
  cards?: CardsVaultService;
  poggle?: PoggleReader;
  library?: D1Database;
  /** Who may use `/operator/*`: the same list that may manage OAuth clients (auth.ts). Absent: nobody. */
  operators?: Pick<AuthEnv, "OPERATOR_USER_IDS" | "PLATFORM_OWNER_IDS">;
  /** How `/operator/apps` fetches a manifest. Defaults to the global fetch and DNS over HTTPS. */
  manifestFetcher?: ManifestFetcher;
  /** Where platform events go (outbox.ts). Absent: they wait in the outbox for the cron. */
  bus?: BusPublisher;
  /** Sign in with Google (google.ts, ADR 0018). Absent: no button, and its routes answer 404. */
  google?: GoogleConfig;
  /**
   * A check that a person is signing in (turnstile.ts). Absent: the sign-in pages carry no widget and
   * nothing is verified. Present: the email and password steps need a token it passes.
   */
  humanCheck?: HumanCheck;
  /** The connections service (connections.ts, ADR 0035). Absent: no Connections page, and its routes answer 404. */
  connections?: ConnectionsOptions;
  /** The messaging service (messaging.ts, ADR 0037). Absent: no Messaging page, and its routes answer 404. */
  messaging?: MessagingOptions;
  /**
   * Runs work after the response (a signing key's retirement, keys.ts). Default: Workers'
   * waitUntil, or at once on its own without an execution context. Tests pass one that holds it.
   */
  later?: (work: () => Promise<void>) => void;
}

const RESEND_WINDOW_SECONDS = 60;
/**
 * Codes sent to one address, and from one IP, per window. Past them the page says to slow down.
 * The IP cap is high enough for a shared office behind one address.
 */
const CODES_PER_EMAIL_MAX = 10;
const CODES_PER_IP_MAX = 100;
const CODES_WINDOW_SECONDS = 60 * 60;
const TWO_FACTOR_OFF_MAX = 5;
const TWO_FACTOR_OFF_WINDOW_SECONDS = 15 * 60;
const WRONG_CODE = "That code isn't right";
const CODE_NOT_SENT = "The code could not be sent. Try again.";
const WAIT_TO_RESEND = "Wait a minute before sending another";
const START_AGAIN = "That took too long. Start again.";
const GOOGLE_FAILED = "Google sign-in didn't work. Try again.";
const HUMAN_CHECK_FAILED = "We couldn't confirm you're a person. Try again.";
/** How long a passed check covers sending a new code to the same address, from the same browser. */
const HUMAN_PASS_SECONDS = 15 * 60;
const GOOGLE_UNVERIFIED = "Google hasn't verified that email. Continue with email instead.";
/** Starts of a Google sign-in per network address, per window: each one writes a row. */
const GOOGLE_STARTS_MAX = 30;
const GOOGLE_STARTS_WINDOW_SECONDS = 10 * 60;
const DEVICE_LOOKUPS_MAX = 10;
const DEVICE_WINDOW_SECONDS = 10 * 60;
const INVITES_MAX = 20;
const INVITES_WINDOW_SECONDS = 60 * 60;
/** Failing grants per client and grant type a minute (ADR 0062): enough for a gateway whose many callers' tokens expire, low enough to bound a flood. */
const GRANT_FAILURES_MAX = 120;
const GRANT_FAILURES_WINDOW_SECONDS = 60;
const grantTrips = new TripTracker();

/** A grant refused for its credential: an unknown client, or a code, token or key that does not hold. */
async function failedGrant(res: Response): Promise<boolean> {
  if (res.status === 401) return true;
  if (res.status !== 400) return false;
  const body = (await res.clone().json().catch(() => null)) as { error?: unknown } | null;
  return body?.error === "invalid_grant" || body?.error === "invalid_client";
}

const REGISTRATIONS_MAX = 20;
const REGISTRATIONS_WINDOW_SECONDS = 60 * 60;
/** Device authorizations started per network address: each one is a stored row and a code someone may be shown. */
export const DEVICE_CODES_MAX = 30;
export const DEVICE_CODES_WINDOW_SECONDS = 15 * 60;
const NOT_MEMBER = "Not a member of that workspace";
const INVITE_EXPIRED = "This invitation has expired";
/** Better Auth's refusals of an emailed code. A reset for an address with no account reads as a wrong code. */
const CODE_REFUSALS = new Set(["INVALID_OTP", "OTP_EXPIRED", "TOO_MANY_ATTEMPTS", "USER_NOT_FOUND"]);

/**
 * Accounts HTTP surface. Better Auth owns the protocol endpoints; this adds the
 * pages it delegates to (login, email verification, org selection, consent,
 * password reset, device approval, app installation), the default `resource`
 * for apps that do not send one, `org_hint`, and the machine grant.
 */
/** The endpoints an MCP client in a browser reaches across origins (ADR 0058). */
const BROWSER_CLIENT_PATHS = new Set(["/.well-known/jwks.json", "/oauth2/register", "/oauth2/token", "/oauth2/revoke"]);
export function browserClientPath(path: string): boolean {
  return (
    BROWSER_CLIENT_PATHS.has(path) ||
    path === "/.well-known/oauth-authorization-server" ||
    path.startsWith("/.well-known/oauth-authorization-server/") ||
    path === "/.well-known/openid-configuration" ||
    path.endsWith("/.well-known/openid-configuration")
  );
}

/**
 * The Better Auth endpoints served over HTTP as they are. Everything else it has (signing in and up,
 * codes, two-step verification, changing a password, a name, a picture or an email, workspace settings,
 * invitations, members and roles, OAuth client management, consent changes, device approval) is reached
 * only through the pages above, which call it with their own limits, checks, mail and audit (callAuth),
 * or not at all. Over HTTP those would skip them, so they answer as an unknown path. A new Better Auth
 * endpoint is closed until it is added here; test/http-surface.test.ts holds the list to this.
 */
const BETTER_AUTH_HTTP_PATHS: ReadonlySet<string> = new Set([
  // OAuth 2.1 and OpenID Connect, for apps and MCP clients (the routes above add their defaults and limits first).
  "/oauth2/authorize",
  "/oauth2/token",
  "/oauth2/register",
  "/oauth2/userinfo",
  "/oauth2/revoke",
  "/oauth2/introspect",
  "/oauth2/end-session",
  "/device/code",
  // A person's own session and grants: read them, or end them (auth.ts audits ending them).
  "/get-session",
  "/sign-out",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/oauth2/get-consent",
  "/oauth2/get-consents",
  "/oauth2/delete-consent",
  // Workspace steps whose hooks (auth.ts) do what the console does: joining by invitation, leaving, deleting.
  "/organization/accept-invitation",
  "/organization/leave",
  "/organization/delete",
  "/ok",
  "/error",
]);

/** Whether Better Auth answers this path over HTTP: discovery, keys and the list above. */
export function servedByBetterAuth(path: string): boolean {
  return path.startsWith("/.well-known/") || browserClientPath(path) || BETTER_AUTH_HTTP_PATHS.has(path);
}

/** What any path nothing here serves answers. */
function notFound(c: Context) {
  return c.json({ error: "not_found" }, 404);
}

export function createApp(auth: Auth, issuer: string, options: AppOptions) {
  const forgotFloorMs = options.forgotFloorMs ?? 1000;
  const mcpOrigin = options.mcpOrigin ?? MCP_ORIGIN;
  const origin = new URL(issuer).origin;
  const app = new Hono();
  // HSTS, nosniff, framing, referrer and permissions on every answer; a CSP where a page does not set its own.
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  // CORS for MCP clients that run in a browser (ADR 0058): discovery, keys, registration, token
  // and revocation only. None of these reads a cookie, so any origin may call them and
  // credentials are never allowed; every page and every cookie-reading endpoint stays same-origin.
  app.use("*", async (c, next) => {
    const from = c.req.header("origin");
    if (!from || !browserClientPath(c.req.path)) return next();
    if (!acceptableOrigin(from)) return c.json({ error: "invalid_request", error_description: "invalid Origin" }, 403);
    if (c.req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": from,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version",
          "access-control-max-age": "600",
          vary: "Origin",
        },
      });
    }
    await next();
    const res = new Response(c.res.body, c.res);
    res.headers.set("access-control-allow-origin", from);
    res.headers.set("access-control-expose-headers", "www-authenticate");
    res.headers.append("vary", "Origin");
    c.res = res;
  });
  const { limits, audit, outbox } = auth.security;
  const log = createLogger("accounts");
  const google = options.google;
  /** The sign-in page, with "Continue with Google" when Google is configured. */
  const humanCheck = options.humanCheck;
  const loginPage = (opts: Parameters<typeof loginPageView>[0], status?: number) =>
    loginPageView({ ...opts, google: Boolean(google), humanCheck: humanCheck?.widget }, status);
  const passwordPage = (opts: Parameters<typeof passwordPageView>[0], status?: number) => passwordPageView({ ...opts, humanCheck: humanCheck?.widget }, status);

  /** With a check configured, whether this form carries a token it passes. Without one, always. */
  async function passedHumanCheck(c: Context, f: Record<string, string | undefined>): Promise<boolean> {
    if (!humanCheck) return true;
    return humanCheck.verify(f[humanCheck.field] || undefined, ipOf(c));
  }

  // A passed check is good for this browser and this address for a while: "Send a new code" on the code
  // page carries no token of its own, so it needs the pass the email step earned. Signed, `__Host-` on https.
  // The signed value names its purpose, so no other value signed with the same secret can stand in for it.
  const humanPassCookie = issuer.startsWith("https:") ? "__Host-human_pass" : "human_pass";
  const humanPassPurpose = "human_pass:";
  const humanPassSecure = issuer.startsWith("https:") ? "; Secure" : "";

  async function humanPass(email: string): Promise<string> {
    const value = `${humanPassPurpose}${Math.floor(Date.now() / 1000) + HUMAN_PASS_SECONDS}:${email}`;
    const signed = encodeURIComponent(`${value}.${await makeSignature(value, (await auth.$context).secret)}`);
    return `${humanPassCookie}=${signed}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${HUMAN_PASS_SECONDS}${humanPassSecure}`;
  }

  /** With a check configured, whether this browser passed it for `email` on the email step, recently. Without one, always. */
  async function heldHumanPass(c: Context, email: string): Promise<boolean> {
    if (!humanCheck) return true;
    const values = cookieValues(c.req.header("cookie"), humanPassCookie);
    const signed = values.length === 1 ? await verifiedCookieValue(values[0]!, (await auth.$context).secret) : undefined;
    if (!signed?.startsWith(humanPassPurpose)) return false;
    const value = signed.slice(humanPassPurpose.length);
    const colon = value.indexOf(":");
    if (colon < 1) return false;
    return Number(value.slice(0, colon)) > Date.now() / 1000 && value.slice(colon + 1) === email;
  }

  /** Count an action under `key`; false once `max` were counted in the window (limits.ts, durable in D1). */
  function allow(key: string, max: number, windowSeconds: number): Promise<boolean> {
    return limits.take(key, max, windowSeconds);
  }

  /** Whether Better Auth refused a password as wrong (not too short, breached or missing). */
  function wrongPassword(json: unknown): boolean {
    return Boolean(json && typeof json === "object" && (json as { code?: unknown }).code === "INVALID_PASSWORD");
  }

  function ipOf(c: Context): string {
    return c.req.header("cf-connecting-ip") ?? "unknown";
  }

  /** Record a security action with the caller's address. */
  function record(c: Context, e: AuditInput): Promise<void> {
    return audit.record({ ip: ipOf(c), ...e });
  }

  /**
   * Send what the outbox holds now, after the response where the platform
   * gives us that (Workers' waitUntil); the cron sends anything left.
   */
  function publishSoon(c: Context): void {
    if (!options.bus) return;
    const bus = options.bus;
    const sending = outbox.drain(bus).catch((err: unknown) => log.warn("outbox drain failed", { error: err instanceof Error ? err.message : String(err) }));
    try {
      c.executionCtx.waitUntil(sending);
    } catch {
      // No execution context (tests, Node): the send runs on its own.
    }
  }

  /** Run `work` after the response (`options.later`); a failure is logged, and the cron resumes what it left. */
  function afterResponse(c: Context, what: string, work: () => Promise<unknown>): void {
    const task = () =>
      work().then(
        () => undefined,
        (err: unknown) => log.warn(`${what} failed`, { error: err instanceof Error ? err.message : String(err) }),
      );
    if (options.later) return options.later(task);
    try {
      c.executionCtx.waitUntil(task());
    } catch {
      // No execution context (tests, Node): it runs on its own.
      void task();
    }
  }

  /**
   * Whether guessing `kind` is already refused for this account or address.
   * The refusal is the same page for every address, with or without an account.
   */
  async function guessesExhausted(c: Context, kind: GuessKind, account: string | undefined, userId?: string | null): Promise<boolean> {
    if (!(await limits.over(guessLimits(kind, account, ipOf(c))))) return false;
    await record(c, { action: "sign_in.locked", actorType: userId ? "user" : "anonymous", actorId: userId ?? "anonymous", userId: userId ?? null, outcome: "failure", detail: { kind } });
    return true;
  }

  /** Count a failed guess against the account and the address, and record it. */
  async function guessFailed(c: Context, kind: GuessKind, account: string | undefined, userId?: string | null): Promise<void> {
    await limits.hit(guessLimits(kind, account, ipOf(c)));
    await record(c, { action: "sign_in.failed", actorType: userId ? "user" : "anonymous", actorId: userId ?? "anonymous", userId: userId ?? null, outcome: "failure", detail: { kind } });
  }

  /** The account an address belongs to, for the audit row only: never shown to the person signing in. */
  async function userIdFor(email: string): Promise<string | null> {
    if (!email) return null;
    return (await (await auth.$context).internalAdapter.findUserByEmail(email.toLowerCase()))?.user.id ?? null;
  }

  /**
   * The account a two-step challenge is for, from Better Auth's challenge
   * cookie (auth.ts). Its signature is checked here, with the same secret
   * Better Auth signs it with, so the account the guess limit counts against
   * cannot be forged, and a request carrying the cookie twice is refused
   * outright: a parser that took one copy while Better Auth checked the other
   * would count a wrong code against nobody.
   */
  async function twoStepChallenge(c: Context): Promise<{ userId: string | undefined } | "none" | "forged"> {
    const context = await auth.$context;
    const name = context.createAuthCookie(TWO_FACTOR_COOKIE).name;
    const values = cookieValues(c.req.header("cookie"), name);
    if (!values.length) return "none";
    if (values.length > 1) return "forged";
    const identifier = await verifiedCookieValue(values[0]!, context.secret);
    if (!identifier) return "forged";
    const row = await context.internalAdapter.findVerificationValue(identifier);
    return { userId: row && new Date(row.expiresAt) > new Date() ? row.value : undefined };
  }

  /** Signed in: the audit row. */
  async function signedIn(c: Context, userId: string, method: string): Promise<void> {
    await record(c, { action: "sign_in", actorType: "user", actorId: userId, userId, detail: { method } });
  }

  /** Call a Better Auth endpoint as the browser would, carrying its cookies. */
  async function callAuth(c: Context, path: string, body: Record<string, unknown>, extraCookies: string[] = []): Promise<AuthCall> {
    const cookie = [c.req.header("cookie"), ...extraCookies.map((sc) => sc.split(";")[0])].filter(Boolean).join("; ");
    const res = await auth.handler(
      new Request(`${issuer}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          origin,
          ...(cookie ? { cookie } : {}),
          // Keep the caller's identity for rate limiting and session metadata.
          ...forwarded(c, ["user-agent", "cf-connecting-ip"]),
        },
        body: JSON.stringify(body),
      }),
    );
    const json: unknown = await res.json().catch(() => null);
    return { status: res.status, json, cookies: res.headers.getSetCookie() };
  }

  function forwarded(c: Context, names: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const n of names) {
      const v = c.req.header(n);
      if (v) out[n] = v;
    }
    return out;
  }

  function seeOther(url: string, cookies: string[]): Response {
    const headers = new Headers({ location: url, "cache-control": "no-store" });
    for (const sc of cookies) headers.append("set-cookie", sc);
    return new Response(null, { status: 303, headers });
  }

  /** Form posts must come from this origin; consent is a state change. */
  function sameOrigin(c: Context): boolean {
    return c.req.header("origin") === origin;
  }

  async function form(c: Context): Promise<Record<string, string>> {
    const body = await c.req.parseBody();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v;
    return out;
  }

  async function sessionUser(c: Context) {
    return auth.api.getSession({ headers: c.req.raw.headers });
  }

  app.get("/healthz", (c) => c.text("ok"));

  app.post("/logout", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const result = await callAuth(c, "/sign-out", {});
    return seeOther("/login", result.cookies);
  });

  app.get("/oauth2/authorize", async (c) => {
    const url = new URL(c.req.url);
    const clientId = url.searchParams.get("client_id");
    // An MCP client names the gateway address it connects to, `<origin>/<org slug>`:
    // that is the gateway's one audience, in that org (ADR 0012).
    const resources = url.searchParams.getAll("resource");
    if (resources.includes(DRIVE_AUDIENCE)) {
      const client = clientId ? await appForClient(auth, clientId) : undefined;
      if (resources.length !== 1 || !client || appAudience(client.metadata.appId) !== DRIVE_AUDIENCE) {
        return c.json({ error: "invalid_target", error_description: "installed products use client credentials for Files" }, 400, { "cache-control": "no-store" });
      }
    }
    const personal = options.library && resources.includes(origin + "/mcp");
    if (personal) {
      if (resources.length !== 1 || !clientId || !(await isMcpClient((await auth.$context).adapter, clientId))) return c.json({error:"invalid_target"},400);
      const requested=(url.searchParams.get("scope")??"").split(/\s+/).filter(Boolean);
      if (requested.some(s=>!permissions.includes(s))) return c.json({error:"invalid_scope"},400);
      url.searchParams.set("scope", [...new Set(["openid","poggle:read",...requested])].join(" "));
    }
    const gateway = resources.map((r) => personal ? {slug:undefined} : gatewayResource(r, mcpOrigin));
    if (gateway.some(Boolean)) {
      url.searchParams.delete("resource");
      resources.forEach((r, i) => url.searchParams.append("resource", gateway[i] ? MCP_AUDIENCE : r));
      const slug = gateway.find((g) => g?.slug)?.slug;
      if (slug && !url.searchParams.has("org_hint")) url.searchParams.set("org_hint", slug);
      return c.redirect(`${url.pathname}${url.search}`, 302);
    }
    // Access tokens are JWTs only when a resource is named, so an app that
    // does not send one gets its own audience, and an MCP client the gateway's.
    if (clientId && !resources.length) {
      const app = await appForClient(auth, clientId);
      if (app) {
        url.searchParams.set("resource", appAudience(app.metadata.appId));
        return c.redirect(`${url.pathname}${url.search}`, 302);
      }
      if (await isMcpClient((await auth.$context).adapter, clientId)) {
        url.searchParams.set("resource", MCP_AUDIENCE);
        return c.redirect(`${url.pathname}${url.search}`, 302);
      }
    }
    const hint = url.searchParams.get("org_hint");
    if (hint) {
      const session = await sessionUser(c);
      if (session) {
        const db = (await auth.$context).adapter;
        const orgId = await resolveOrgHint(db, hint, session.user.id);
        if (orgId) await auth.api.setActiveOrganization({ headers: c.req.raw.headers, body: { organizationId: orgId } });
      }
    }
    return auth.handler(c.req.raw);
  });

  /** A response with Better Auth's cookies added (a session, or the two-factor challenge). */
  function withCookies(res: Response, cookies: string[]): Response {
    for (const sc of cookies) res.headers.append("set-cookie", sc);
    return res;
  }

  /** Where a sign-in carries on to: the OAuth request it started from, or a page here. */
  interface Resume {
    oauthQuery?: string | undefined;
    next?: string | undefined;
  }

  function resumeOf(f: Record<string, string | undefined>): Resume {
    const oauthQuery = f.oauth_query || undefined;
    return oauthQuery ? { oauthQuery } : { next: safeNext(f.next) };
  }

  /**
   * Email a code, within the limits: one a minute per address (a second
   * request inside the minute sends nothing; the first code still works), and
   * a cap per address and per IP. Nothing here depends on whether the address
   * has an account.
   */
  async function sendCode(c: Context, email: string, type: CodePurpose): Promise<"sent" | "wait" | "limited" | "failed"> {
    if (!(await allow(`code-wait:${type}:${email}`, 1, RESEND_WINDOW_SECONDS))) return "wait";
    if (!(await allow(`code-email:${email}`, CODES_PER_EMAIL_MAX, CODES_WINDOW_SECONDS))) return "limited";
    if (!(await allow(`code-ip:${ipOf(c)}`, CODES_PER_IP_MAX, CODES_WINDOW_SECONDS))) return "limited";
    // A reset code is sent only to an address with an account; the answer is the same either way.
    const path = type === "forget-password" ? "/email-otp/request-password-reset" : "/email-otp/send-verification-otp";
    const sent = await callAuth(c, path, type === "forget-password" ? { email } : { email, type });
    return sent.status >= 400 ? "failed" : "sent";
  }

  /** What went wrong with an email code, in words that never say whether the address has an account. */
  function codeRefusal(json: unknown): { error: string; status: number } {
    const code = errorCode(json);
    if (code === "OTP_EXPIRED") return { error: "That code has expired. Send a new one.", status: 400 };
    if (code === "TOO_MANY_ATTEMPTS") return { error: "Too many tries. Send a new code.", status: 429 };
    return { error: WRONG_CODE, status: 400 };
  }

  /**
   * Signed in (a session cookie is in `cookies`): confirm the address if it is
   * not yet, ask a new account its name, then carry on.
   */
  async function finishSignIn(c: Context, user: { email: string; emailVerified: boolean; name?: string | null }, cookies: string[], r: Resume) {
    const target = r.oauthQuery ? resumeAuthorize(r.oauthQuery, { signedIn: true }) : (r.next ?? "/");
    if (!user.emailVerified) {
      await sendCode(c, user.email, "email-verification");
      return seeOther(`/verify?next=${encodeURIComponent(target)}`, cookies);
    }
    if (!user.name?.trim()) return seeOther(`/welcome?next=${encodeURIComponent(target)}`, cookies);
    return seeOther(target, cookies);
  }

  /** After the email code or the password: the authenticator step if it is on, else signed in. */
  async function afterFirstFactor(c: Context, result: AuthCall, r: Resume, method: string) {
    const json = result.json as { twoFactorRedirect?: boolean; user?: { id: string; email: string; emailVerified: boolean; name?: string | null } } | null;
    if (json?.twoFactorRedirect) return withCookies(twoFactorPage(r), result.cookies);
    if (!json?.user) return errorPage(errorMessage(result.json));
    await signedIn(c, json.user.id, method);
    return finishSignIn(c, json.user, result.cookies, r);
  }

  app.get("/login", async (c) => {
    const query = new URL(c.req.url).search.slice(1);
    const clientId = c.req.query("client_id");
    const app = clientId ? await appForClient(auth, clientId) : undefined;
    const next = safeNext(c.req.query("next"));
    if (!query && origin === "https://admetos.si") {
      const session = await sessionUser(c);
      if (session) return seeOther("/dashboard", []);
      return loginPage({ next: "/dashboard" });
    }
    return loginPage(next ? { next } : { oauthQuery: query || undefined, appName: app?.name });
  });

  // Email first. Every address gets the same answer: the code page.
  app.post("/login", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const r = resumeOf(f);
    const email = normalEmail(f.email);
    if (!email) return loginPage({ ...r, ...(f.email ? { email: f.email } : {}), error: "Enter a valid email" }, 400);
    if (!(await passedHumanCheck(c, f))) return loginPage({ ...r, email, error: HUMAN_CHECK_FAILED, emailValid: true }, 400);
    const sent = await sendCode(c, email, "sign-in");
    if (sent === "limited") return tooManyPage();
    if (sent === "failed") return loginPage({ ...r, email, error: CODE_NOT_SENT }, 502);
    return humanCheck ? withCookies(codePage({ ...r, email }), [await humanPass(email)]) : codePage({ ...r, email });
  });

  app.post("/login/resend", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const r = resumeOf(f);
    const email = normalEmail(f.email);
    if (!email) return loginPage({ ...r, error: "Enter a valid email" }, 400);
    // Sending a code signs a new address up, so it needs the check the email step passed.
    if (!(await heldHumanPass(c, email))) return loginPage({ ...r, email, error: HUMAN_CHECK_FAILED, emailValid: true }, 400);
    const sent = await sendCode(c, email, "sign-in");
    if (sent === "limited") return tooManyPage();
    if (sent === "wait") return codePage({ ...r, email, error: WAIT_TO_RESEND }, 429);
    if (sent === "failed") return codePage({ ...r, email, error: CODE_NOT_SENT }, 502);
    return codePage({ ...r, email, sent: true });
  });

  // A right code signs in, creating the account (verified) for a new address.
  app.post("/login/code", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const r = resumeOf(f);
    const email = normalEmail(f.email);
    if (!email) return loginPage({ ...r, error: "Enter a valid email" }, 400);
    const code = (f.code ?? "").trim();
    if (await guessesExhausted(c, "code", email, await userIdFor(email))) return tooManyPage();
    if (!CODE_FORMAT.test(code)) return codePage({ ...r, email, error: WRONG_CODE }, 400);
    const result = await callAuth(c, "/sign-in/email-otp", { email, otp: code });
    if (result.status >= 400) {
      await guessFailed(c, "code", email, await userIdFor(email));
      const refusal = codeRefusal(result.json);
      return codePage({ ...r, email, error: refusal.error }, refusal.status);
    }
    return afterFirstFactor(c, result, r, "code");
  });

  app.get("/login/password", (c) => {
    const r = resumeOf({ oauth_query: c.req.query("oauth_query"), next: c.req.query("next") });
    return passwordPage({ ...r, email: c.req.query("email") ?? "" });
  });

  app.post("/login/password", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const r = resumeOf(f);
    const email = (f.email ?? "").trim();
    const account = email.toLowerCase();
    if (!(await passedHumanCheck(c, f))) return passwordPage({ ...r, email, error: HUMAN_CHECK_FAILED }, 400);
    // Locked out reads the same for every address, with an account or without.
    if (await guessesExhausted(c, "password", account, await userIdFor(account))) return tooManyPage();
    const result = await callAuth(c, "/sign-in/email", { email, password: f.password ?? "" });
    if (result.status === 429) return tooManyPage();
    // An unknown address, an account without a password and a wrong password read the same.
    if (result.status >= 400) {
      await guessFailed(c, "password", account, await userIdFor(account));
      return passwordPage({ ...r, email, error: "Wrong email or password" }, 401);
    }
    return afterFirstFactor(c, result, r, "password");
  });

  // The second step: the authenticator code or a backup code, against the challenge cookie.
  app.post("/login/two-factor", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const r = resumeOf(f);
    const backup = (f.backupCode ?? "").trim();
    // Authenticator and backup codes share one limit per account (the challenge's) and per address.
    const challenge = await twoStepChallenge(c);
    if (challenge === "forged") {
      await guessFailed(c, "two-step", undefined);
      return loginPage({ ...r, error: START_AGAIN, emailValid: true }, 401);
    }
    const challenged = challenge === "none" ? undefined : challenge.userId;
    if (await guessesExhausted(c, "two-step", challenged, challenged)) return tooManyPage();
    const result = backup
      ? await callAuth(c, "/two-factor/verify-backup-code", { code: backup })
      : await callAuth(c, "/two-factor/verify-totp", { code: (f.code ?? "").trim() });
    if (result.status >= 400) {
      const code = errorCode(result.json);
      if (code !== "INVALID_TWO_FACTOR_COOKIE") await guessFailed(c, "two-step", challenged, challenged);
      if (code === "ACCOUNT_TEMPORARILY_LOCKED") return tooManyPage();
      if (code === "INVALID_TWO_FACTOR_COOKIE" || code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE") {
        return withCookies(loginPage({ ...r, error: START_AGAIN, emailValid: true }, 401), result.cookies);
      }
      return twoFactorPage({ ...r, error: WRONG_CODE }, 401);
    }
    return afterFirstFactor(c, result, r, backup ? "backup_code" : "authenticator");
  });

  // ---- Sign in with Google (google.ts, ADR 0018): an optional upstream, off unless both secrets are set.

  const googleRedirectUri = `${origin}/login/google/callback`;
  /** Binds the round trip to this browser: the state, signed. `__Host-` on https, so no subdomain can set it. */
  const googleCookie = issuer.startsWith("https:") ? "__Host-google_state" : "google_state";

  function googleCookieHeader(value: string, maxAge: number): string {
    const secure = issuer.startsWith("https:") ? "; Secure" : "";
    return `${googleCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  }

  // Leaving for Google: a state, a nonce and a PKCE verifier, kept here for 10 minutes with where to come back to.
  app.post("/login/google", async (c) => {
    if (!google) return c.json({ error: "not_found" }, 404);
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const r = resumeOf(await form(c));
    if (!(await allow(`google-start:${ipOf(c)}`, GOOGLE_STARTS_MAX, GOOGLE_STARTS_WINDOW_SECONDS))) return tooManyPage();
    const state = generateRandomString(32, "a-z", "A-Z", "0-9");
    const nonce = generateRandomString(32, "a-z", "A-Z", "0-9");
    const verifier = generateRandomString(64, "a-z", "A-Z", "0-9");
    const context = await auth.$context;
    await context.internalAdapter.createVerificationValue({
      identifier: `google-${state}`,
      value: JSON.stringify({ nonce, verifier, ...r }),
      expiresAt: new Date(Date.now() + GOOGLE_STEP_SECONDS * 1000),
    });
    const signed = encodeURIComponent(`${state}.${await makeSignature(state, context.secret)}`);
    const to = googleAuthorizeUrl({ clientId: google.clientId, redirectUri: googleRedirectUri, state, nonce, codeChallenge: await codeChallenge(verifier) });
    return seeOther(to, [googleCookieHeader(signed, GOOGLE_STEP_SECONDS)]);
  });

  // Back from Google. The state must match this browser's cookie and a live, unused round trip; the ID token must verify.
  app.get("/login/google/callback", async (c) => {
    if (!google) return c.json({ error: "not_found" }, 404);
    const clear = googleCookieHeader("", 0);
    const refuse = async (reason: GoogleRefusal | "state", r: Resume, message: string) => {
      await limits.hit(guessLimits("google", undefined, ipOf(c)));
      await record(c, { action: "sign_in.failed", actorType: "anonymous", actorId: "anonymous", outcome: "failure", detail: { kind: "google", reason } });
      return withCookies(loginPage({ ...r, error: message, emailValid: true }, 400), [clear]);
    };
    if (await guessesExhausted(c, "google", undefined)) return withCookies(tooManyPage(), [clear]);
    const context = await auth.$context;
    const state = c.req.query("state") ?? "";
    const values = cookieValues(c.req.header("cookie"), googleCookie);
    const bound = values.length === 1 ? await verifiedCookieValue(values[0]!, context.secret) : undefined;
    if (!state || !bound || !timingSafeEqual(bound, state)) return refuse("state", {}, START_AGAIN);
    // Single use: the row is consumed before anything else, so a replayed callback finds nothing.
    const row = await context.internalAdapter.consumeVerificationValue(`google-${state}`);
    if (!row || new Date(row.expiresAt) <= new Date()) return refuse("state", {}, START_AGAIN);
    const saved = JSON.parse(row.value) as { nonce: string; verifier: string } & Resume;
    const r: Resume = saved.oauthQuery ? { oauthQuery: saved.oauthQuery } : { next: safeNext(saved.next) };
    // Cancelled at Google: back to the sign-in page, nothing to say.
    if (c.req.query("error")) return withCookies(loginPage(r), [clear]);
    const code = c.req.query("code");
    if (!code) return refuse("token_exchange", r, GOOGLE_FAILED);
    let identity;
    try {
      identity = await googleIdentity(google, { code, verifier: saved.verifier, redirectUri: googleRedirectUri, nonce: saved.nonce });
    } catch (err) {
      if (!(err instanceof GoogleRefused)) throw err;
      return refuse(err.reason, r, err.reason === "email_unverified" ? GOOGLE_UNVERIFIED : GOOGLE_FAILED);
    }
    const { headers, response } = await auth.api.googleSignIn({
      body: { sub: identity.sub, email: identity.email },
      headers: new Headers(forwarded(c, ["user-agent", "cf-connecting-ip"])),
      returnHeaders: true,
    });
    return withCookies(await afterFirstFactor(c, { status: 200, json: response, cookies: headers.getSetCookie() }, r, "google"), [clear]);
  });

  // A new account's name: asked once, before anything that shows it (tokens, invitations, the personal space).
  app.get("/welcome", async (c) => {
    const session = await sessionUser(c);
    const next = continueTo(c);
    if (!session) return c.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
    if (!session.user.emailVerified) return c.redirect(`/verify?next=${encodeURIComponent(next)}`, 302);
    if (session.user.name?.trim()) return c.redirect(next, 302);
    return namePage({ next });
  });

  app.post("/welcome", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const next = safeNext(f.next) ?? "/";
    const session = await sessionUser(c);
    if (!session) return seeOther(`/login?next=${encodeURIComponent(next)}`, []);
    if (session.user.name?.trim()) return seeOther(next, []);
    const name = (f.name ?? "").trim().slice(0, 100);
    if (!name) return namePage({ next, error: "Enter your name" }, 400);
    const updated = await callAuth(c, "/update-user", { name });
    if (updated.status >= 400) return namePage({ next, error: errorMessage(updated.json) }, 400);
    await namePersonalSpace((await auth.$context).adapter, session.user.id, name);
    return seeOther(next, updated.cookies);
  });

  app.get("/select-org", async (c) => {
    const session = await sessionUser(c);
    const query = new URL(c.req.url).search.slice(1);
    if (!session) return c.redirect(`/login?${query}`, 302);
    const db = (await auth.$context).adapter;
    const hint = c.req.query("org_hint");
    const hinted = hint ? await resolveOrgHint(db, hint, session.user.id) : undefined;
    if (hinted) return chooseOrg(c, query, { organizationId: hinted });
    return selectOrgPage({ oauthQuery: query, orgs: await listUserOrgs(db, session.user.id) });
  });

  app.post("/select-org", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const choice = f.organizationId ? { organizationId: f.organizationId } : { name: f.name ?? "", slug: f.slug ?? "" };
    return chooseOrg(c, f.oauth_query ?? "", choice);
  });

  async function chooseOrg(c: Context, oauthQuery: string, choice: { organizationId: string } | { name: string; slug: string }) {
    const selected =
      "organizationId" in choice
        ? await callAuth(c, "/organization/set-active", { organizationId: choice.organizationId })
        : await callAuth(c, "/organization/create", choice);
    if (selected.status >= 400) {
      const session = await sessionUser(c);
      const orgs = session ? await listUserOrgs((await auth.$context).adapter, session.user.id) : [];
      return selectOrgPage({ oauthQuery, orgs, error: errorMessage(selected.json) }, 400);
    }
    // Asked to switch (`prompt=select_account`): the choice ends that prompt. Otherwise the post-login step resumes.
    const switching = (new URLSearchParams(oauthQuery).get("prompt") ?? "").split(" ").includes("select_account");
    const next = await callAuth(c, "/oauth2/continue", { ...(switching ? { selected: true } : { postLogin: true }), oauth_query: oauthQuery }, selected.cookies);
    const url = redirectUrl(next.json);
    if (!url) return errorPage(errorMessage(next.json));
    return seeOther(url, [...selected.cookies, ...next.cookies]);
  }

  app.get("/consent", async (c) => {
    const clientId = c.req.query("client_id");
    const oauthQuery = new URL(c.req.url).search.slice(1);
    const app = clientId ? await appForClient(auth, clientId) : undefined;
    if (app) return consentPage({ oauthQuery, appName: app.name, scope: c.req.query("scope") });
    // An MCP client named itself: never as one of the apps on Admetos, and the page says where it returns to.
    const db = (await auth.$context).adapter;
    if (!clientId || !(await isMcpClient(db, clientId))) return errorPage("Unknown app");
    const client = await db.findOne<{ name?: string | null }>({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] });
    const redirect = c.req.query("redirect_uri");
    const returnsTo = redirect && URL.canParse(redirect) ? new URL(redirect).host : undefined;
    const appName = selfChosenName(client?.name, await registeredAppNames(db));
    return consentPage({ oauthQuery, appName, scope: c.req.query("scope"), selfNamed: true, ...(returnsTo ? { returnsTo } : {}) });
  });

  /** Names no self-registered client may take: Admetos, the apps it draws, and every app registered from a manifest. */
  async function registeredAppNames(db: Awaited<typeof auth.$context>["adapter"]): Promise<string[]> {
    const rows = await db.findMany<{ name?: string | null; metadata?: unknown }>({ model: "oauthClient", where: [{ field: "metadata", operator: "contains", value: '"admetos"' }] });
    const apps = rows.flatMap((r) => {
      const meta = clientAppMetadata(r.metadata);
      return meta ? [r.name ?? meta.appId, meta.appId] : [];
    });
    return ["Admetos", ...ART_APPS, ...apps];
  }

  app.post("/consent", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const result = await callAuth(c, "/oauth2/consent", { accept: f.accept === "true", oauth_query: f.oauth_query ?? "" });
    const url = redirectUrl(result.json);
    if (!url) return errorPage(errorMessage(result.json));
    return seeOther(url, result.cookies);
  });

  /** Where to go from a page the authorize flow sent the person to: an explicit `next`, else that OAuth request. */
  function continueTo(c: Context): string {
    const next = safeNext(c.req.query("next"));
    if (next) return next;
    const query = new URL(c.req.url).search.slice(1);
    return c.req.query("client_id") ? resumeAuthorize(query) : "/";
  }

  app.get("/verify", async (c) => {
    const session = await sessionUser(c);
    const next = continueTo(c);
    if (!session) return c.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
    if (session.user.emailVerified) return c.redirect(next, 302);
    return checkEmailPage({ email: session.user.email, next });
  });

  // The code confirms the address of the signed-in person; it never signs anyone in.
  app.post("/verify", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const next = safeNext(f.next) ?? "/";
    const session = await sessionUser(c);
    if (!session) return seeOther(`/login?next=${encodeURIComponent(next)}`, []);
    const email = session.user.email;
    if (!session.user.emailVerified) {
      const code = (f.code ?? "").trim();
      if (await guessesExhausted(c, "code", email.toLowerCase(), session.user.id)) return tooManyPage();
      if (!CODE_FORMAT.test(code)) return checkEmailPage({ email, next, error: WRONG_CODE }, 400);
      const verified = await callAuth(c, "/email-otp/verify-email", { email, otp: code });
      if (verified.status >= 400) {
        await guessFailed(c, "code", email.toLowerCase(), session.user.id);
        const refusal = codeRefusal(verified.json);
        return checkEmailPage({ email, next, error: refusal.error }, refusal.status);
      }
    }
    return seeOther(session.user.name?.trim() ? next : `/welcome?next=${encodeURIComponent(next)}`, []);
  });

  app.post("/verify/resend", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const next = safeNext(f.next) ?? "/";
    const session = await sessionUser(c);
    if (!session) return seeOther(`/login?next=${encodeURIComponent(next)}`, []);
    if (session.user.emailVerified) return seeOther(next, []);
    const email = session.user.email;
    const sent = await sendCode(c, email, "email-verification");
    if (sent === "limited") return tooManyPage();
    if (sent === "wait") return checkEmailPage({ email, next, error: WAIT_TO_RESEND }, 429);
    if (sent === "failed") return checkEmailPage({ email, next, error: CODE_NOT_SENT }, 502);
    return checkEmailPage({ email, next, sent: true });
  });

  app.get("/forgot", () => forgotPage());

  /**
   * Send a reset code, within the sendCode limits, taking at least `forgotFloorMs`.
   * Better Auth sends nothing to an address without an account. So that wrong,
   * expired and used-up codes read the same for it too, it gets a code nobody
   * knows, stored in the same place and with the same lifetime and tries.
   */
  async function sendResetCode(c: Context, email: string) {
    const started = Date.now();
    const sent = await sendCode(c, email, "forget-password");
    if (sent === "sent") {
      const context = await auth.$context;
      if (!(await context.internalAdapter.findUserByEmail(email))) {
        await context.internalAdapter.createVerificationValue({
          identifier: `forget-password-otp-${email}`,
          // Not the hash of any code, so nothing typed matches it.
          value: `${generateRandomString(43, "a-z", "A-Z", "0-9")}:0`,
          expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000),
        });
      }
    }
    const wait = forgotFloorMs - (Date.now() - started);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    // A failed send is not shown: only an address with an account reaches the mailer.
    return sent;
  }

  // The same next page whether or not the address has an account.
  app.post("/forgot", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const email = normalEmail(f.email);
    if (!email) return forgotPage({ ...(f.email ? { email: f.email } : {}), error: "Enter a valid email" }, 400);
    if ((await sendResetCode(c, email)) === "limited") return tooManyPage();
    return resetPage({ email });
  });

  app.post("/forgot/resend", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const email = normalEmail((await form(c)).email);
    if (!email) return forgotPage({ error: "Enter a valid email" }, 400);
    const sent = await sendResetCode(c, email);
    if (sent === "limited") return tooManyPage();
    if (sent === "wait") return resetPage({ email, error: WAIT_TO_RESEND }, 429);
    return resetPage({ email, sent: true });
  });

  // Reset links are gone; one from before says so.
  app.get("/reset", () => resetLinkGonePage());

  // The right code sets the password and ends every session (back-channel logout to each app). It
  // signs nobody in, so two-step verification is still asked at the next sign-in.
  app.post("/reset", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const email = normalEmail(f.email);
    if (!email) return forgotPage({ error: "Enter a valid email" }, 400);
    const code = (f.code ?? "").trim();
    const userId = await userIdFor(email);
    if (await guessesExhausted(c, "reset", email, userId)) return tooManyPage();
    if (!CODE_FORMAT.test(code)) return resetPage({ email, error: WRONG_CODE }, 400);
    const result = await callAuth(c, "/email-otp/reset-password", { email, otp: code, password: f.password ?? "" });
    if (result.status >= 400) {
      const reason = errorCode(result.json);
      if (reason && CODE_REFUSALS.has(reason)) await guessFailed(c, "reset", email, userId);
      // Password refusals (too short, breached, breach service unreachable) come only before the code is
      // checked, or after a right one, so they say nothing about whether the address has an account.
      if (reason && CODE_REFUSALS.has(reason)) {
        const refusal = codeRefusal(result.json);
        return resetPage({ email, error: refusal.error }, refusal.status);
      }
      return resetPage({ email, error: errorMessage(result.json) }, 400);
    }
    if (userId) await record(c, { action: "password.reset", actorType: "user", actorId: userId, userId });
    return resetDonePage();
  });

  // RFC 8628: an app without a `resource` gets its own audience, as on /oauth2/authorize.
  app.post("/device/code", async (c) => {
    if (!(await allow(`device-code:${ipOf(c)}`, DEVICE_CODES_MAX, DEVICE_CODES_WINDOW_SECONDS))) {
      return c.json({ error: "temporarily_unavailable", error_description: "too many device authorizations; try again later" }, 429);
    }
    const req = c.req.raw;
    if (!(req.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) return auth.handler(req);
    const params = new URLSearchParams(await req.clone().text());
    const clientId = params.get("client_id") ?? basicClientId(req.headers.get("authorization"));
    if (params.getAll("resource").includes(DRIVE_AUDIENCE) && (!clientId || (await appForClient(auth, clientId))?.metadata.appId !== DRIVE_APP)) {
      return c.json({ error: "invalid_target" }, 400, { "cache-control": "no-store" });
    }
    const known = clientId && !params.has("resource") ? await appForClient(auth, clientId) : undefined;
    if (!known) return auth.handler(req);
    params.set("resource", appAudience(known.metadata.appId));
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    return auth.handler(new Request(req.url, { method: "POST", headers, body: params.toString() }));
  });

  // Token requests: the app's own audience by default, the event bus's from a refresh token (bus.ts).
  // Failing grants are counted per client and grant type (ADR 0062), never per address: the gateway trades
  // from a few addresses for everyone, and keying on its address would let one looping caller lock it out.
  // Every grant runs and a valid one is always served; past the limit a failing one gets 429 instead.
  app.post("/oauth2/token", async (c) => {
    const req = c.req.raw;
    if (Number(req.headers.get("content-length") ?? 0) > BODY_CAPS.oauth) {
      return c.json({ error: "invalid_request", error_description: "request body is too large" }, 413, { "cache-control": "no-store" });
    }
    const form = (req.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded");
    const params = form ? new URLSearchParams(await req.clone().text()) : null;
    const clientId = params?.get("client_id") ?? basicClientId(req.headers.get("authorization"));
    const res = params && clientId ? await tokenGrant(auth, req, params, clientId, mcpOrigin, options.library ? origin + "/mcp" : undefined) : await auth.handler(req);
    if (!(await failedGrant(res))) return res;
    const key = `grant-failure:client:${(params?.get("grant_type") ?? "unknown").slice(0, 128)}:${(clientId ?? "none").slice(0, 128)}`;
    if (await allow(key, GRANT_FAILURES_MAX, GRANT_FAILURES_WINDOW_SECONDS)) return res;
    if (grantTrips.refused(key, Date.now())) log.warn("ratelimit.tripped", { class: "credential_failure", surface: "oauth_token" });
    const wait = await limits.retryAfter(key, GRANT_FAILURES_MAX, GRANT_FAILURES_WINDOW_SECONDS);
    const cors = Object.fromEntries([...res.headers].filter(([name]) => name.startsWith("access-control-")));
    return rateLimitedResponse(Math.max(1, wait), { headers: cors });
  });

  // ---- the MCP gateway (mcp.ts, ADR 0012)

  // RFC 7591, for MCP clients only: a name and redirect URIs are all a client chooses here.
  // No cookie or credential is passed on, so the provider registers it as anonymous and
  // applies its fixed defaults: public, MCP_CLIENT_SCOPES, linked to the gateway's audience alone.
  app.post("/oauth2/register", async (c) => {
    if (!(await allow(`register:${ipOf(c)}`, REGISTRATIONS_MAX, REGISTRATIONS_WINDOW_SECONDS))) {
      return c.json({ error: "temporarily_unavailable", error_description: "too many registrations; try again later" }, 429);
    }
    const body = registrationBody(await c.req.json().catch(() => null));
    if (typeof body === "string") return c.json({ error: "invalid_client_metadata", error_description: body }, 400);
    return auth.handler(
      new Request(`${issuer}/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      }),
    );
  });

  // The installed apps the gateway may reach for the bearer of a gateway token, with
  // the scopes an exchange would give there. Only ever presented to its own issuer.
  if(options.library){
    app.get("/.well-known/oauth-protected-resource/mcp", c=>c.json(metadata(origin),200,{"cache-control":"no-store","access-control-allow-origin":"*"}));
    app.all("/mcp",async c=>{
      c.header("cache-control","private, no-store");
      const from=c.req.header("origin");
      if(from && ![origin,"https://chatgpt.com","https://claude.ai"].includes(from))return c.text("Forbidden",403);
      if(from){
        c.header("access-control-allow-origin",from);c.header("vary","Origin");
        c.header("access-control-allow-methods","GET, POST, OPTIONS");
        c.header("access-control-allow-headers","authorization, content-type, accept, mcp-protocol-version");
        c.header("access-control-expose-headers","www-authenticate");
      }
      if(c.req.method==="OPTIONS")return c.body(null,204);
      const unauthorized=()=>c.json({error:"invalid_token"},401,{"www-authenticate":'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="poggle:read"'});
      const token=/^Bearer (\S+)$/i.exec(c.req.header("authorization")??"")?.[1];
      if(!token)return unauthorized();
      const db=(await auth.$context).adapter;
      try{
        const jwks=createLocalJWKSet((await auth.api.getJwks()) as unknown as JSONWebKeySet);
        const sub=await resolveSubject(db,await verifyGatewayToken(token,jwks,issuer));
        if(sub.kind!=="person"||!sub.scopes.includes("poggle:read")||sub.org.role!=="owner"||!isPlatformOwner(options.operators,sub.userId)||!await isMcpClient(db,sub.clientId))return c.json({error:"insufficient_scope"},403);
        const personal=(await listUserOrgs(db,sub.userId)).find(o=>o.personal && o.id===sub.org.id);
        if(!personal)return c.json({error:"select_personal_workspace"},403);
        const lib=await openLibrary(options.library!,personal.id,sub.userId);
        if(!lib)return notFound(c);
        const response=await handleLibrary(c.req.raw,lib,sub.scopes.includes("poggle:checkpoint"));
        response.headers.set("cache-control","private, no-store");
        if(from){response.headers.set("access-control-allow-origin",from);response.headers.set("vary","Origin")}
        return response;
      }catch(e){if(e instanceof Refused)return unauthorized();throw e}
    });
  }
  app.get("/mcp/apps", async (c) => {
    const bearer = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const unauthorized = (description: string) =>
      c.json({ error: "invalid_token", error_description: description }, 401, { "www-authenticate": 'Bearer error="invalid_token"', "cache-control": "no-store" });
    if (!bearer) return unauthorized("send a gateway token");
    const db = (await auth.$context).adapter;
    try {
      const jwks = createLocalJWKSet((await auth.api.getJwks()) as unknown as JSONWebKeySet);
      const subject = await resolveSubject(db, await verifyGatewayToken(bearer, jwks, issuer), auth.accessKeyCheck, async (orgId, userId) => {
        const membershipVersion = await currentMembershipVersion(auth.security.db, orgId, userId);
        const teams = await teamsOfMember(auth.security.db, orgId, userId);
        return { membershipVersion, teams };
      });
      const { id, slug, name } = subject.org;
      const ids = c.req.queries("app") ?? [];
      if (ids.length > 1 || (ids.length === 1 && !AppId.safeParse(ids[0]).success)) {
        return c.json({ error: "invalid_request", error_description: "expected one app id" }, 400, { "cache-control": "no-store" });
      }
      return c.json({ org: { id, slug, name }, apps: await mcpCatalog(db, subject, ids[0]) }, 200, { "cache-control": "no-store" });
    } catch (err) {
      if (err instanceof Refused) return unauthorized(err.message);
      throw err;
    }
  });

  app.get("/device", async (c) => {
    const userCode = (c.req.query("user_code") ?? "").trim();
    const user = await verifiedUser(c, `/device${userCode ? `?user_code=${encodeURIComponent(userCode)}` : ""}`);
    if (user instanceof Response) return user;
    if (!userCode) return deviceEntryPage();
    const found = await pendingDevice(user.id, userCode);
    if (found instanceof Response) return found;
    const db = (await auth.$context).adapter;
    return deviceConfirmPage({ userCode: found.row.userCode, appName: found.appName, scope: found.row.scope, orgs: await listUserOrgs(db, user.id) });
  });

  app.post("/device", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const user = await verifiedUser(c, "/device");
    if (user instanceof Response) return user;
    const found = await pendingDevice(user.id, f.user_code ?? "");
    if (found instanceof Response) return found;
    const db = (await auth.$context).adapter;
    if (f.accept !== "true") {
      await denyDeviceCode(db, found.row, user.id);
      return deviceDonePage(false);
    }
    // Every account has at least its personal space, so there is always one to pick.
    const orgId = f.organizationId ?? "";
    if (!(await findOrgClaim(db, orgId, user.id))) return errorPage(NOT_MEMBER);
    if (!(await approveDeviceCode(db, found.row, user.id, orgId))) return deviceEntryPage({ error: "That code is not valid or has expired" }, 400);
    return deviceDonePage(true);
  });

  /** A pending device request and its app, counting each lookup against the user's limit. */
  async function pendingDevice(userId: string, userCode: string) {
    const db = (await auth.$context).adapter;
    if (!(await allow(`device:${userId}`, DEVICE_LOOKUPS_MAX, DEVICE_WINDOW_SECONDS))) return tooManyPage();
    const row = await findPendingDeviceCode(db, userCode);
    const app = row?.oauthClientId ? await appForClient(auth, row.oauthClientId) : undefined;
    if (!row || !app) return deviceEntryPage({ error: "That code is not valid or has expired" }, 400);
    return { row, appName: app.name };
  }

  // ---- installations: an org admin grants an app its declared scopes (installations.ts)

  /** A signed-in, verified user who has given their name, or the redirect to get one. */
  async function verifiedUser(c: Context, here: string) {
    const session = await sessionUser(c);
    if (!session) return seeOther(`/login?next=${encodeURIComponent(here)}`, []);
    if (!session.user.emailVerified) return seeOther(`/verify?next=${encodeURIComponent(here)}`, []);
    if (!session.user.name?.trim()) return seeOther(`/welcome?next=${encodeURIComponent(here)}`, []);
    return session.user;
  }

  /** The orgs the user may install apps in, narrowed to `only` (id or slug) when given. */
  async function adminOrgs(userId: string, only?: string) {
    const db = (await auth.$context).adapter;
    const orgs = await listUserOrgs(db, userId);
    const admin = [];
    for (const o of orgs) if (await canManageApps(db, o.id, userId)) admin.push(o);
    return only ? admin.filter((o) => o.id === only || o.slug === only) : admin;
  }

  const NOT_ADMIN = "Only a workspace's owners and admins can install apps";

  app.get("/install", async (c) => {
    const url = new URL(c.req.url);
    const user = await verifiedUser(c, `${url.pathname}${url.search}`);
    if (user instanceof Response) return user;
    const known = await findApp((await auth.$context).adapter, c.req.query("app") ?? "");
    if (!known) return errorPage("Unknown app");
    const orgs = await adminOrgs(user.id, c.req.query("org"));
    if (!orgs.length) return forbiddenPage(NOT_ADMIN);
    const fromProduct = c.req.query("from") === "product" && orgs.length === 1 && catalog.some(p=>p.id===known.appId);
    return installPage({ ...await installationTerms(known), orgs, fromProduct });
  });

  app.post("/install", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const user = await verifiedUser(c, `/install?app=${encodeURIComponent(f.app ?? "")}`);
    if (user instanceof Response) return user;
    const db = (await auth.$context).adapter;
    const known = await findApp(db, f.app ?? "");
    if (!known) return errorPage("Unknown app");
    const org = await findOrg(db, f.organizationId ?? "");
    if (!org || !(await canManageApps(db, org.id, user.id))) return forbiddenPage(NOT_ADMIN);
    const terms = await installationTerms(known);
    const fromProduct = f.from === "product" && catalog.some(p=>p.id===known.appId);
    // Older clients submit just the app and workspace. They cannot have
    // reviewed a new endpoint-free grant. Every current form carries the
    // comparison, even when the registration has no event declarations.
    if ((f.reviewedGrant !== undefined || known.legacySubscribes !== undefined) && f.reviewedGrant !== terms.reviewedGrant) {
      const orgs = await adminOrgs(user.id, org.id);
      if (!orgs.length) return forbiddenPage(NOT_ADMIN);
      return installPage({ ...terms, orgs, fromProduct, error: "Review the current permissions before installing this app." }, 409);
    }
    let installed;
    try {
      installed = await install(db, { orgId: org.id, appId: known.appId, declared: known.scopes, subscribes: known.subscribes, tools: known.mcpTools ?? [], by: user.id });
    } catch (error) {
      if (!(error instanceof InstallationChanged)) throw error;
      const orgs = await adminOrgs(user.id, org.id);
      if (!orgs.length) return forbiddenPage(NOT_ADMIN);
      return installPage({ ...terms, orgs, fromProduct, error: "The installation changed. Review these permissions again before installing." }, 409);
    }
    await record(c, {
      action: "installation.created",
      actorType: "user",
      actorId: user.id,
      organizationId: org.id,
      target: known.appId,
      detail: { installationId: installed.id, scopes: installed.scopes.join(" "), events: (installed.subscribes ?? []).join(" "), tools: await toolsDigest(installed.tools ?? []) },
    });
    return seeOther(fromProduct ? productPath(known.appId,org.slug) : `/orgs/${encodeURIComponent(org.slug)}`, []);
  });

  async function overview(c: Context) {
    const user = await verifiedUser(c, c.req.path + new URL(c.req.url).search);
    if (user instanceof Response) return user;
    if(options.companyHome && /^\/dashboard\/?$/.test(c.req.path) && c.req.query("view")!=="directory")return companyPage();
    return dashboard(auth.security.db, user, isPlatformOwner(options.operators, user.id), {
      create: c.req.path === "/dashboard/new",
      directoryOnly: c.req.path === "/dashboard/workspaces",
      selected: c.req.path === "/dashboard" || c.req.path === "/dashboard/" || c.req.path === "/dashboard/overview" ? c.req.query("org") : undefined,
      cloud: options.companyHome,
      gateway: !!options.autonomy,
      messaging: !!options.messaging,
      connections: !!options.connections,
      cards: !!options.cards,
      wallet: !!options.wallet,
    });
  }
  if(options.companyHome){
    app.get("/company/state",async c=>{
      const session=await sessionUser(c);
      if(!session?.user.emailVerified||!session.user.name?.trim())return c.json({error:"login"},401,privateHeaders);
      const user=session.user, db=(await auth.$context).adapter;
      const spaces=await listUserOrgs(db,user.id), slug=c.req.query("org");
      const space=slug===undefined ? spaces[0] : spaces.find(o=>o.slug===slug);
      const claim=space && await findOrgClaim(db,space.id,user.id);
      if(!space || !claim || !isMemberRole(claim.role))return c.json({error:"workspace"},403,privateHeaders);
      const owner=isPlatformOwner(options.operators,user.id),manager=isManager(claim.role);
      const handle=c.req.query("approval");
      if(handle!==undefined){
        if(!options.autonomy||!/^apr_[0-9a-z]{26}$/.test(handle))return c.json({error:"approval"},404,privateHeaders);
        const detail=await readDecision(options.autonomy,space.id,handle);
        if(!detail||detail==="unavailable"||detail.record.handle!==handle||detail.record.decision!=="require_approval")
          return c.json({error:"approval"},404,privateHeaders);
        const approval=detail.approval;
        if(!approval||approval.handle!==handle||approval.argumentsHash!==detail.record.argumentsHash)
          return c.json({error:"approval"},409,privateHeaders);
        const canAnswer=approval.status==="pending"&&isWaiting(detail.record,Date.now())&&Date.parse(approval.expiresAt)>Date.now();
        const urn="urn:admetos:govern:call_approval:"+handle;
        const available=canAnswer&&(await resolveUrn(db,urn)).ok;
        return c.json({status:approval.status,expires:approval.expiresAt,available,
          votes:approval.votes.map(v=>({who:v.principal.kind,decision:v.decision,at:v.at}))},200,privateHeaders);
      }
      const personalOwner=space.personal && claim.role==="owner" ? user.id : undefined;
      const data=await companyView({db,space,spaces,owner,manager,colors:auth.security.db,
        ...(options.dashboardFiles ? {
          files: {
            service: options.dashboardFiles,
            caller: { orgId: space.id, personal: space.personal, userId: user.id, role: claim.role },
          },
        } : {}),
        role:claim.role,personalOwner,hasPoggle:!!(owner && personalOwner && options.poggle),
        runtime:!!options.cloudAgents && !!(await activeInstallation(db,space.id,CLOUD_AGENTS)),
        gateway:options.autonomy,wallet:options.wallet,activity:options.cloudEvents ?? options.activity,
        token:async()=> (await auth.api.consoleBusToken({body:{org:{id:space.id,slug:space.slug,name:space.name}}})).token,
        connections:!!options.connections,composio:manager&&!!options.composioKey});
      return c.json({...data,subject:user.id,viewer:{name:user.name,email:user.email}},200,privateHeaders);
    });
    app.post("/company/:org/:action",async c=>{
      if(!sameOrigin(c)||c.req.header("content-type")?.split(";")[0]!=="application/json")
        return c.json({error:"request"},403,privateHeaders);
      const session=await sessionUser(c);
      if(!session?.user.emailVerified||!session.user.name?.trim())return c.json({error:"login"},401,privateHeaders);
      const user=session.user, db=(await auth.$context).adapter;
      const space=(await listUserOrgs(db,user.id)).find(s=>s.slug===c.req.param("org"));
      const claim=space && await findOrgClaim(db,space.id,user.id);
      if(!space||!claim||!isMemberRole(claim.role))return c.json({error:"workspace"},403,privateHeaders);
      const input:unknown=await c.req.json().catch(()=>null);
      if(c.req.param("action")==="agents"){
        if(!options.cloudAgents||!await activeInstallation(db,space.id,CLOUD_AGENTS))return c.json({error:"runtime"},404,privateHeaders);
        const person={id:user.id,role:claim.role};
        const api=agentCommands(async()=> (await auth.api.consoleAgentsToken({body:{
          org:{id:space.id,slug:space.slug,name:space.name},person}})).token);
        try{return c.json(await api(input,user.id,isManager(claim.role)),200,privateHeaders)}
        catch(e){
          const code=e instanceof RefusedCommand?400:e instanceof AgentsApiError?e.status:502;
          return c.json({error:"runtime"},code===400||code===403||code===404||code===409||code===429?code:502,privateHeaders);
        }
      }
      if(!isManager(claim.role))return c.json({error:"workspace"},403,privateHeaders);
      if(c.req.param("action")==="integrations"&&options.composioKey){
        try{
          const result=await integrations(options.composioKey,{person:user.id,org:space.id,
            callback:origin+"/dashboard?org="+encodeURIComponent(space.slug)+"#integrations"},input);
          return c.json(result,200,privateHeaders);
        }catch(e){return c.json({error:"integration"},e instanceof InvalidIntegration?400:502,privateHeaders)}
      }
      return c.json({error:"unavailable"},404,privateHeaders);
    });
  }
  app.get("/dashboard", overview);
  app.get("/dashboard/", overview);
  app.get("/dashboard/overview", overview);
  app.get("/dashboard/new", overview);
  app.get("/dashboard/workspaces", overview);

  async function workspacePage(c: Context) {
    const url = new URL(c.req.url);
    const user = await verifiedUser(c, url.pathname + url.search);
    if (user instanceof Response) return user;
    const db = (await auth.$context).adapter;
    const spaces = await listUserOrgs(db, user.id);
    const requested = c.req.query("org");
    const product = c.req.param("product");
    if (product && requested === undefined && spaces.length > 1 && !url.searchParams.has("view")) {
      return chooseProductWorkspace(db, product, spaces, isPlatformOwner(options.operators, user.id), user);
    }
    const space = requested === undefined ? spaces[0] : spaces.find(s => s.slug === requested);
    if (!space) return requested === undefined ? seeOther("/dashboard/workspaces", []) : forbiddenPage(NOT_MEMBER);
    const claim = await findOrgClaim(db, space.id, user.id);
    if (!claim || claim.role === "app" || claim.role === "agent") return forbiddenPage(NOT_MEMBER);
    const owner = isPlatformOwner(options.operators, user.id);
    const manager = isManager(claim.role);
    const picker = spaces.length < 2 ? "" : `<form class="space-picker" method="get" action="${esc(url.pathname)}">
      <label for="space">Workspace</label><select id="space" name="org">${spaces.map(o =>
        `<option value="${esc(o.slug)}"${o.id === space.id ? " selected" : ""}>${esc(o.name)}</option>`).join("")}</select>
      <button class="ui-btn" type="submit">Switch</button></form>`;
    const poggle = owner && space.personal && claim.role === "owner" ? options.poggle : undefined;
    const mode = url.searchParams.get("view");
    if (product === "poggle" && (mode === "context" || mode === "export" || mode === "briefs")) {
      c.header("cache-control", "private, no-store");
      if (!poggle) return notFound(c);
      if(options.library && mode!=="briefs" && !url.searchParams.has("note") && !url.searchParams.has("area")){
        const lib=await openLibrary(options.library,space.id,user.id);
        if(lib)return mode==="export" ? lib.archive() : libraryView(lib,space.slug,url.searchParams);
      }
      const data = await poggle(space.id, user.id, mode === "export");
      if (!data) return notFound(c);
      if (mode === "export") return downloadBox(data);
      return pogglePage(data, space.slug, url.searchParams);
    }
    const common = { space, owner, person: user, manager, picker, db, hasPoggle: !!poggle };
    if (url.pathname.startsWith("/dashboard/products")) {
      if (product && options.operators && isOperator(options.operators, user.id)) {
        const signInSetup = signInApps.some(app => app.id === product)
          ? signInPath + "?app=" + encodeURIComponent(product) : signInPath + "#pending";
        return productPage({ ...common, signInSetup }, product, c.req.query("category"));
      }
      return productPage(common, product, c.req.query("category"));
    }
    const tab = url.pathname === "/dashboard/agents" ? "agents" : url.pathname === "/dashboard/approvals" ? "approvals" : "activity";
    return missionPage(common, { tab, audit, sql:auth.security.db, gateway:options.autonomy, activity:!!options.activity, filter:c.req.query("filter"), agent:c.req.query("agent") });
  }
  app.get("/dashboard/products", workspacePage);
  app.get("/dashboard/products/:product", workspacePage);
  app.get("/dashboard/agents", workspacePage);
  app.get("/dashboard/activity", workspacePage);
  app.get("/dashboard/approvals", workspacePage);

  // Platform administration has a distinct grant from OAuth registration and workspace ownership.
  function recentSignIn(created: Date) {
    const age = Date.now() - new Date(created).getTime();
    return age >= 0 && age <= 600_000;
  }

  async function administration(c: Context) {
    c.header("cache-control", "no-store");
    const session = await sessionUser(c);
    if (!session) return seeOther("/login?next=%2Fadmin", []);
    const grants = options.operators;
    if (!grants || !session.user.emailVerified || !isPlatformOwner(grants, session.user.id)) return notFound(c);
    const post = c.req.method === "POST";
    if (post && !sameOrigin(c)) return c.text("forbidden", 403);
    if (!(await allow(`admin:${session.user.id}`, 90, 60))) return tooManyPage();
    const enrolled = !!session.user.twoFactorEnabled;
    if (!enrolled && !recentSignIn(session.session.createdAt)) return renewEnrollment();
    if (!enrolled) return challenge(false, false, post ? 403 : 200);
    const verified = await hasProof(auth.security.db, session.session.id);
    if (!verified && post && c.req.path === "/admin/verify") {
      const userId = session.user.id;
      if (!(await allow(`admin-verify:${userId}`, 5, 300)) || await guessesExhausted(c, "two-step", userId, userId)) return tooManyPage();
      const code = (await form(c)).code?.trim() ?? "";
      const proof = CODE_FORMAT.test(code) ? await callAuth(c, "/two-factor/verify-totp", { code }) : undefined;
      if (!proof || proof.status >= 400 || !await grantProof(auth.security.db, session.session.id, userId)) {
        await guessFailed(c, "two-step", userId, userId);
        return challenge(true, true, 403);
      }
      return seeOther("/admin", proof.cookies);
    }
    if (!verified) return challenge(true, false, post ? 403 : 200);
    if (c.req.path === "/admin/verify") return seeOther("/admin", []);
    return adminConsole(auth, grants, { id: session.session.id, userId: session.user.id, verified }, c.req.param("id"), c.req.query("page"),
      post ? await form(c) : undefined);
  }
  app.get("/admin", administration);
  app.get("/admin/", administration);
  app.post("/admin/search", administration);
  app.post("/admin/verify", administration);
  app.get("/admin/users/:id", administration);
  app.post("/admin/users/:id", administration);

  // ---- operators: register an app from its manifest (operator.ts, specs/console.md "Operators")

  /**
   * A signed-in, verified operator, or the response refusing them. Anyone else
   * gets exactly what an unknown path gets, so the page's existence is not revealed.
   */
  async function operator(c: Context, path = "/operator/apps") {
    const here = encodeURIComponent(path);
    const session = await sessionUser(c);
    if (!session) return seeOther(`/login?next=${here}`, []);
    if (!options.operators || !isOperator(options.operators, session.user.id)) return notFound(c);
    if (!session.user.emailVerified) return seeOther(`/verify?next=${here}`, []);
    if (isPlatformOwner(options.operators, session.user.id) && (!session.user.twoFactorEnabled || !await hasProof(auth.security.db, session.session.id))) {
      return seeOther("/admin", []);
    }
    return session.user;
  }

  app.get(signInPath, async (c) => {
    const user = await operator(c, signInPath);
    if (user instanceof Response) return user;
    return signInAppsPage((await auth.$context).adapter, isPlatformOwner(options.operators, user.id), issuer, c.req.query("app"));
  });

  app.get("/operator/apps", async (c) => {
    const user = await operator(c);
    return user instanceof Response ? user : operatorAppsPage();
  });

  // Fetch or take the pasted manifest, check it as the conformance suite would offline, and show what would be registered.
  /**
   * Where an already registered app lives now, when a manifest would move it
   * elsewhere: an update from another origin replaces the app's redirect URIs,
   * so the operator must confirm the move on purpose.
   */
  async function registrationAt(appId: string, homepage: string) {
    const db = (await auth.$context).adapter;
    const client = await db.findOne<RegisteredWebClient>({
      model: "oauthClient", select: ["clientId", "uri", "metadata"],
      where: [
        { field: "softwareId", value: appId },
        { field: "applicationType", value: "web" },
      ],
    });
    const reviewed = await registrationRevision(client);
    if (!client?.uri) return { reviewed, from: undefined };
    const origin = (u: string) => {
      try {
        return new URL(u).origin;
      } catch {
        return u;
      }
    };
    return { reviewed, from: origin(client.uri) === origin(homepage) ? undefined : origin(client.uri) };
  }

  app.post("/operator/apps/review", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await operator(c);
    if (user instanceof Response) return user;
    const f = await form(c);
    const pasted = f.manifest?.trim();
    let json: unknown;
    if (pasted) {
      try {
        json = parseManifestDocument(pasted);
      } catch {
        return operatorAppsPage({ manifest: pasted, problems: ["Not JSON"] }, 400);
      }
    } else {
      const origin = (f.origin ?? "").trim();
      if (!origin) return operatorAppsPage({ problems: ["Enter an origin"] }, 400);
      const fetched = await fetchManifestFrom(origin, options.manifestFetcher ?? defaultManifestFetcher());
      if (!fetched.ok) return operatorAppsPage({ origin, problems: [fetched.problem] }, 400);
      json = fetched.json;
    }
    const checked = checkManifest(json);
    // Formatting must not make a valid document too large for registration.
    const pretty = JSON.stringify(json, null, 2);
    const text = new TextEncoder().encode(pretty).length <= MANIFEST_DOCUMENT_BYTES ? pretty : JSON.stringify(json);
    if (new TextEncoder().encode(text).length > MANIFEST_DOCUMENT_BYTES) {
      return operatorAppsPage({ problems: ["The normalized manifest exceeds 64 KiB"] }, 400);
    }
    if (!checked.ok) return operatorAppsPage({ manifest: text, problems: checked.problems }, 400);
    const existing = await findApp((await auth.$context).adapter, checked.manifest.id);
    const { reviewed, from } = existing ? await registrationAt(checked.manifest.id, checked.manifest.homepage) : { reviewed: "unregistered", from: undefined };
    return operatorReviewPage({ manifest: text, summary: manifestSummary(checked.manifest), existing: Boolean(existing), reviewed, ...(from ? { movedFrom: from } : {}) });
  });

  // Register or update exactly what the review page showed. The manifest is checked again here.
  app.post("/operator/apps", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await operator(c);
    if (user instanceof Response) return user;
    const f = await form(c);
    const preset = signInApps.find(app => app.id === f.preset);
    if (f.preset !== undefined && (!preset || f.confirmed !== "yes" || f.manifest !== undefined || f.rotate || f.move)) {
      return c.text("Review the application addresses before registering.", 400);
    }
    let json: unknown;
    try {
      json = preset ? signInManifest(preset) : parseManifestDocument(f.manifest ?? "");
    } catch {
      return operatorAppsPage({ problems: ["Not JSON"] }, 400);
    }
    const rotateSecret = f.rotate === "true";
    const claimed = json as { id?: unknown; homepage?: unknown } | null;
    if (claimed && typeof claimed.id === "string" && typeof claimed.homepage === "string") {
      const { from } = await registrationAt(claimed.id, claimed.homepage);
      if (from && f.move !== "true") {
        return operatorAppsPage({ manifest: f.manifest, problems: [`${claimed.id} is registered at ${from}. Confirm the move to register it elsewhere`] }, 400);
      }
    }
    let registered;
    try {
      registered = await registerAppFromManifest(auth, json, { headers: c.req.raw.headers, rotateSecret, signInOnly: !!preset, operator: { actorId: user.id, ip: ipOf(c), ...(f.reviewed !== undefined ? { reviewed: f.reviewed } : {}) } });
    } catch (err) {
      if (err instanceof ManifestRejected) return operatorAppsPage({ manifest: f.manifest, problems: err.problems }, 400);
      // An earlier provider step may have succeeded. Avoid echoing the
      // provider error or implying that retrying a rotation is safe.
      log.error("app registration incomplete", {});
      return operatorAppsPage({ problems: [
        "Registration did not finish. The web tool policy or credentials may already have changed. Check the client and operator audit before trying again.",
      ] }, 500);
    }
    // The whole operation succeeded, including any secret rotation or
    // native-client update. Publication of the web tool policy was earlier.
    await record(c, {
      action: "operator.app_registered", actorType: "operator", actorId: user.id, target: registered.appId,
      detail: { clientId: registered.clientId, created: registered.created, rotated: Boolean(registered.rotated) },
    });
    if (registered.toolsPublished) {
      try {
        await drainToolReleases(auth.security.db, registered.appId);
      } catch {
        log.warn("workspace audit delivery deferred", { appId: registered.appId });
      }
    }
    if (preset) {
      return signInAppsPage((await auth.$context).adapter, isPlatformOwner(options.operators, user.id), issuer, preset.id, registered);
    }
    const name = (await findApp((await auth.$context).adapter, registered.appId))?.name ?? registered.appId;
    return operatorDonePage({
      name,
      created: registered.created,
      clientId: registered.clientId,
      ...(registered.clientSecret ? { clientSecret: registered.clientSecret } : {}),
      ...(registered.native ? { nativeClientId: registered.native.clientId } : {}),
    });
  });

  // An operator's action answers 303 to the page, which shows its result once (a cookie it clears),
  // so reloading the result never repeats the action.
  const doneCookie = issuer.startsWith("https:") ? "__Host-operator_done" : "operator_done";
  const doneSecure = issuer.startsWith("https:") ? "; Secure" : "";

  function doneThen(path: string, message: string): Response {
    return seeOther(path, [`${doneCookie}=${encodeURIComponent(message)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=60${doneSecure}`]);
  }

  /** The page, with the result of the action that led here, if any, shown this once. */
  async function withDone(c: Context, render: (done: string | undefined) => Response | Promise<Response>): Promise<Response> {
    const [done] = cookieValues(c.req.header("cookie"), doneCookie);
    const res = await render(done);
    if (done !== undefined) res.headers.append("set-cookie", `${doneCookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${doneSecure}`);
    return res;
  }

  // The kill switch (ADR 0011): an agent id stops getting tokens in every workspace, and its workspace hears `agent.revoked`.
  app.get("/operator/agents", async (c) => {
    const user = await operator(c, "/operator/agents");
    return user instanceof Response ? user : withDone(c, (done) => operatorAgentsPage(done ? { done } : {}));
  });

  app.post("/operator/agents", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await operator(c, "/operator/agents");
    if (user instanceof Response) return user;
    const f = await form(c);
    const agentId = (f.agentId ?? "").trim();
    const status = f.status === AGENT_STATUS.revoked ? AGENT_STATUS.revoked : f.status === AGENT_STATUS.active ? AGENT_STATUS.active : undefined;
    if (!agentId || !status) return operatorAgentsPage({ agentId, error: "Enter an agent id" }, 400);
    const found = await setAgentStatus((await auth.$context).adapter, agentId, status, { security: auth.security, by: user.id });
    if (!found) return operatorAgentsPage({ agentId, error: "No agent with that id" }, 404);
    publishSoon(c);
    return doneThen("/operator/agents", status === AGENT_STATUS.revoked ? `Revoked ${agentId}` : `Reactivated ${agentId}`);
  });

  // The issuer's signing keys: the one place they change, audited (keys.ts, ADR 0028).
  app.get("/operator/keys", async (c) => {
    const user = await operator(c, "/operator/keys");
    if (user instanceof Response) return user;
    const db = (await auth.$context).adapter;
    const [keys, retirements] = await Promise.all([listSigningKeys(db), retirementProgress(db, auth.security)]);
    return withDone(c, (done) => operatorKeysPage(keys, { retirements, ...(done ? { done } : {}) }));
  });

  app.post("/operator/keys", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await operator(c, "/operator/keys");
    if (user instanceof Response) return user;
    const { current } = await rotateSigningKey(await auth.$context, auth.security, user.id);
    return doneThen("/operator/keys", `Rotated. ${current} signs from now on`);
  });

  /** A key that can be retired: published, and not current. */
  async function retirable(kid: string) {
    return (await listSigningKeys((await auth.$context).adapter)).find((k) => k.kid === kid && k.retiresAt);
  }

  app.get("/operator/keys/retire", async (c) => {
    const user = await operator(c, "/operator/keys");
    if (user instanceof Response) return user;
    const key = await retirable(c.req.query("kid") ?? "");
    return key ? operatorRetireKeyPage({ kid: key.kid }) : seeOther("/operator/keys", []);
  });

  app.post("/operator/keys/retire", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await operator(c, "/operator/keys");
    if (user instanceof Response) return user;
    const f = await form(c);
    const kid = (f.kid ?? "").trim();
    const reason = (f.reason ?? "").trim();
    if (!(await retirable(kid))) return seeOther("/operator/keys", []);
    if (!reason) return operatorRetireKeyPage({ kid, error: "Enter a reason" }, 400);
    const db = (await auth.$context).adapter;
    const outcome = await retireSigningKey(db, auth.security, { kid, by: user.id, reason });
    if (!outcome.retired) return seeOther("/operator/keys", []);
    // Announcing it and signing people out takes steps; they run after this answer, and the cron resumes them.
    afterResponse(c, "signing key retirement", () =>
      driveRetirements(db, auth.security, { endSessions: auth.endSessions, ...(options.bus ? { bus: options.bus } : {}) }),
    );
    return doneThen("/operator/keys", `Retired ${kid}. Signing out ${outcome.sessions} ${outcome.sessions === 1 ? "session" : "sessions"}`);
  });

  // ---- console: your account, your orgs and the people and apps in them (members.ts)

  // The public apex maps /account to /. A standalone Accounts issuer also serves the same link.
  app.on("GET", ["/", "/account", "/account/"], async (c) => {
    const session = await sessionUser(c);
    if (!session) return c.redirect("/login", 302);
    if (!session.user.emailVerified) return c.redirect("/verify?next=%2F", 302);
    if (!session.user.name?.trim()) return c.redirect("/welcome?next=%2F", 302);
    return renderAccount(c);
  });

  /** The user's password hash, if they have one. */
  async function passwordHash(userId: string): Promise<string | undefined> {
    const accounts = await (await auth.$context).internalAdapter.findAccounts(userId);
    return accounts.find((a) => a.providerId === "credential" && a.password)?.password ?? undefined;
  }

  async function renderAccount(c: Context, error?: string, status = 200, about?: "erase") {
    const session = await sessionUser(c);
    if (!session) return c.redirect("/login", 302);
    const db = (await auth.$context).adapter;
    // Personal workspace first, then the others (listUserOrgs' order).
    const orgs = [];
    for (const o of await listUserOrgs(db, session.user.id)) {
      const claim = await findOrgClaim(db, o.id, session.user.id);
      if (claim && isMemberRole(claim.role)) orgs.push({ slug: o.slug, name: o.name, role: claim.role, personal: o.personal });
    }
    const sessions = (await listSessions(db, session.user.id)).map((s) => ({
      id: s.id,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      current: s.id === session.session.id,
    }));
    return accountPage(
      {
        name: session.user.name,
        email: session.user.email,
        orgs,
        sessions,
        platformOwner: session.user.emailVerified && isPlatformOwner(options.operators, session.user.id),
        hasPassword: Boolean(await passwordHash(session.user.id)),
        twoFactor: Boolean(session.user.twoFactorEnabled),
        messaging: Boolean(options.messaging),
        eraseBlockers: await eraseBlockers(db, session.user.id),
        cards: Boolean(options.cards),
        ...(about === "erase" ? { eraseError: true } : {}),
        ...(c.req.method === "GET" && c.req.query("sign_in") === "cancelled"
          ? { notice: "Sign-in cancelled. No new access was granted." } : {}),
        ...(error ? { error } : {}),
      },
      status,
    );
  }

  // Set a first password, or change it (which signs out every other session and ends app refresh tokens, as a reset does).
  app.post("/password", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const f = await form(c);
    const newPassword = f.password ?? "";
    if (await passwordHash(user.id)) {
      // The current password is a guess like any other: a stolen session must not get unlimited tries at it.
      const account = user.email.toLowerCase();
      if (await guessesExhausted(c, "password", account, user.id)) return tooManyPage();
      const changed = await callAuth(c, "/change-password", { currentPassword: f.currentPassword ?? "", newPassword, revokeOtherSessions: true });
      if (changed.status >= 400) {
        if (wrongPassword(changed.json)) await guessFailed(c, "password", account, user.id);
        return renderAccount(c, errorMessage(changed.json), 400);
      }
      // As a reset does: refresh tokens with offline_access outlive the sessions just ended, so a
      // grant taken with the old password would otherwise survive the change.
      await (await auth.$context).adapter.updateMany({
        model: "oauthRefreshToken",
        where: [
          { field: "userId", value: user.id },
          { field: "revoked", value: null },
        ],
        update: { revoked: new Date() },
      });
      await record(c, { action: "password.changed", actorType: "user", actorId: user.id, userId: user.id });
      return seeOther("/", changed.cookies);
    }
    try {
      // Fails closed: if the breach service cannot be reached, no password is set.
      if (breachedPasswordCheckOn(auth) && (await isPasswordCompromised(newPassword))) {
        return renderAccount(c, BREACHED_PASSWORD, 400);
      }
      await auth.api.setPassword({ body: { newPassword }, headers: c.req.raw.headers });
    } catch (err) {
      if (err instanceof APIError) return renderAccount(c, err.message, 400);
      throw err;
    }
    await record(c, { action: "password.set", actorType: "user", actorId: user.id, userId: user.id });
    return seeOther("/", []);
  });

  // ---- two-step verification: an authenticator app and backup codes (Better Auth's twoFactor plugin)

  async function ownerEnrollmentCheck(c: Context, user: { id: string; twoFactorEnabled?: boolean | null }) {
    if (!isPlatformOwner(options.operators, user.id)) return;
    if (user.twoFactorEnabled) return c.text("Platform owners must keep their authenticator active.", 403);
    const active = await sessionUser(c);
    if (!active || active.user.id !== user.id || !recentSignIn(active.session.createdAt)) return renewEnrollment();
  }

  app.post("/two-step/setup", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const blocked = await ownerEnrollmentCheck(c, user);
    if (blocked) return blocked;
    const f = await form(c);
    const account = user.email.toLowerCase();
    if (f.password && (await guessesExhausted(c, "password", account, user.id))) return tooManyPage();
    const enabled = await callAuth(c, "/two-factor/enable", { method: "totp", ...(f.password ? { password: f.password } : {}) });
    const uri = (enabled.json as { totpURI?: string } | null)?.totpURI;
    if (enabled.status >= 400 || !uri) {
      if (f.password && wrongPassword(enabled.json)) await guessFailed(c, "password", account, user.id);
      return renderAccount(c, errorMessage(enabled.json), 400);
    }
    return twoFactorSetupPage({ uri, key: totpKey(uri) });
  });

  // The first code from the app turns it on; the backup codes are shown this once.
  app.post("/two-step/confirm", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const blocked = await ownerEnrollmentCheck(c, user);
    if (blocked) return blocked;
    const f = await form(c);
    const uri = (f.uri ?? "").startsWith("otpauth://") ? f.uri! : "";
    const code = (f.code ?? "").trim();
    const confirmed = CODE_FORMAT.test(code) ? await callAuth(c, "/two-factor/verify-totp", { code }) : undefined;
    if (!confirmed || confirmed.status >= 400) {
      if (!uri) return renderAccount(c, WRONG_CODE, 400);
      return twoFactorSetupPage({ uri, key: totpKey(uri), error: WRONG_CODE }, 400);
    }
    const { backupCodes } = await auth.api.viewBackupCodes({ body: { userId: user.id } });
    await record(c, { action: "two_factor.enabled", actorType: "user", actorId: user.id, userId: user.id });
    // Turning it on replaces the session (Better Auth rotates it on the change).
    return withCookies(backupCodesPage(backupCodes, isPlatformOwner(options.operators, user.id)), confirmed.cookies);
  });

  // Turning it off takes a current authenticator code, a backup code, or the password.
  app.post("/two-step/off", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    if (isPlatformOwner(options.operators, user.id) && user.twoFactorEnabled) return c.text("Platform owners must keep their authenticator active.", 403);
    if (!(await allow(`two-step-off:${user.id}`, TWO_FACTOR_OFF_MAX, TWO_FACTOR_OFF_WINDOW_SECONDS))) return tooManyPage();
    const proof = (await form(c)).proof ?? "";
    let proven = false;
    if (CODE_FORMAT.test(proof.trim())) proven = (await callAuth(c, "/two-factor/verify-totp", { code: proof.trim() })).status < 400;
    else if (BACKUP_CODE_FORMAT.test(proof.trim())) {
      proven = (await callAuth(c, "/two-factor/verify-backup-code", { code: proof.trim(), disableSession: true })).status < 400;
    }
    if (!proven) {
      const hash = await passwordHash(user.id);
      proven = Boolean(hash && proof && (await (await auth.$context).password.verify({ hash, password: proof })));
    }
    if (!proven) return renderAccount(c, "That code or password isn't right", 400);
    const context = await auth.$context;
    await context.internalAdapter.updateUser(user.id, { twoFactorEnabled: false });
    await context.adapter.deleteMany({ model: "twoFactor", where: [{ field: "userId", value: user.id }] });
    await record(c, { action: "two_factor.disabled", actorType: "user", actorId: user.id, userId: user.id });
    return seeOther("/", []);
  });

  app.post("/orgs", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const f = await form(c);
    // The console does not change which org the next sign-in picks.
    const created = await callAuth(c, "/organization/create", { name: f.name ?? "", slug: f.slug ?? "", keepCurrentActiveOrganization: true });
    const slug = created.json && typeof created.json === "object" && "slug" in created.json ? created.json.slug : undefined;
    if (created.status >= 400 || typeof slug !== "string") {
      if (f.from === "dashboard") return dashboard(auth.security.db, user, isPlatformOwner(options.operators, user.id), { create: true, failed: true, values: f });
      return renderAccount(c, errorMessage(created.json), 400);
    }
    if (f.from === "dashboard") return seeOther("/dashboard?org=" + encodeURIComponent(slug), created.cookies);
    return seeOther(`/orgs/${encodeURIComponent(slug)}`, created.cookies);
  });

  // Ending a session goes through Better Auth's revoke, so the session hook sends back-channel logout (backchannel.ts).
  app.post("/sessions/end", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const id = (await form(c)).session ?? "";
    const target = (await listSessions((await auth.$context).adapter, user.id)).find((s) => s.id === id);
    if (!target) return renderAccount(c, "That session has already ended", 400);
    const ended = await callAuth(c, "/revoke-session", { token: target.token });
    if (ended.status >= 400) return renderAccount(c, errorMessage(ended.json), 400);
    return seeOther("/", []);
  });

  // ---- MCP access keys (access-keys.ts, ADR 0059): for AI clients that take only a pasted key

  async function renderAccessKeys(user: { id: string; name: string; email: string }, extra: { selected?: string | undefined; minted?: { key: string; name: string; slug: string }; error?: string } = {}, status = 200) {
    const db = (await auth.$context).adapter;
    const workspaces = [];
    for (const o of await listUserOrgs(db, user.id)) {
      if (await findOrgClaim(db, o.id, user.id)) workspaces.push({ id: o.id, slug: o.slug, name: o.name, personal: o.personal });
    }
    if (extra.selected !== undefined && !workspaces.some(w => w.slug === extra.selected)) return forbiddenPage(NOT_MEMBER);
    return accessKeysPage({ person:user, keys: await listAccessKeys(auth.security.db, user.id), workspaces, mcpOrigin, ...extra }, status);
  }

  app.get("/mcp-keys", async (c) => {
    const user = await verifiedUser(c, "/mcp-keys" + new URL(c.req.url).search);
    if (user instanceof Response) return user;
    return renderAccessKeys(user, { selected: c.req.query("org") });
  });

  // The key is in this response's body only: never in a URL, a redirect or a log.
  app.post("/mcp-keys", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/mcp-keys");
    if (user instanceof Response) return user;
    const body = await c.req.parseBody({ all: true });
    const one = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
    const ticked = ([] as unknown[]).concat(body.scope ?? []).filter((s): s is string => typeof s === "string");
    const scopes = scopesForPreset(one("preset") || undefined, ticked);
    const db = (await auth.$context).adapter;
    const org = (await listUserOrgs(db, user.id)).find((o) => o.slug === one("org"));
    try {
      if (!org) throw new AccessKeyRefused("You are not a member of that workspace.");
      const { key, record } = await mintAccessKey(auth.security.db, db, auth.security.audit, {
        userId: user.id,
        organizationId: org.id,
        name: one("name"),
        scopes,
        days: Number(one("days")),
        ip: ipOf(c),
      });
      return renderAccessKeys(user, { selected: org.slug, minted: { key, name: record.name, slug: org.slug } });
    } catch (err) {
      if (err instanceof AccessKeyRefused) return renderAccessKeys(user, { selected: org?.slug, error: err.message }, 400);
      throw err;
    }
  });

  for (const [path, act] of [
    ["/mcp-keys/revoke", revokeAccessKey],
    ["/mcp-keys/delete", deleteAccessKey],
  ] as const) {
    app.post(path, async (c) => {
      if (!sameOrigin(c)) return c.text("forbidden", 403);
      const user = await verifiedUser(c, "/mcp-keys");
      if (user instanceof Response) return user;
      const fields = await form(c);
      const id = fields.key ?? "";
      const selected = fields.workspace;
      if (!(await act(auth.security.db, auth.security.audit, user.id, id, ipOf(c)))) return renderAccessKeys(user, { selected, error: "That key is not yours, or is already gone." }, 404);
      return seeOther(selected ? "/mcp-keys?org=" + encodeURIComponent(selected) + "#keys" : "/mcp-keys#keys", []);
    });
  }

  // ---- your data (rights.ts, ADR 0020): download it, or delete the account

  // A download of everything Accounts holds about the viewer. A post, so another site cannot spend the limit.
  app.post("/account/export", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const session = await sessionUser(c);
    if (!(await allow(`exports:${user.id}`, EXPORTS_MAX, EXPORTS_WINDOW_SECONDS))) return tooManyPage();
    const data = await exportAccount((await auth.$context).adapter, auth.security, user.id, session?.session.id);
    if (!data) return seeOther("/login", []);
    await record(c, { action: "account.exported", actorType: "user", actorId: user.id, userId: user.id });
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="admetos-account-${data.exportedAt.slice(0, 10)}.json"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });

  /** Email a fresh code that confirms deleting the account, within the same limits as any code. */
  async function sendEraseCode(c: Context, user: { id: string; email: string }): Promise<"sent" | "wait" | "limited" | "failed"> {
    const email = user.email.toLowerCase();
    if (!(await allow(`code-wait:erase:${email}`, 1, RESEND_WINDOW_SECONDS))) return "wait";
    if (!(await allow(`code-email:${email}`, CODES_PER_EMAIL_MAX, CODES_WINDOW_SECONDS))) return "limited";
    if (!(await allow(`code-ip:${ipOf(c)}`, CODES_PER_IP_MAX, CODES_WINDOW_SECONDS))) return "limited";
    const code = generateRandomString(6, "0-9");
    const internal = (await auth.$context).internalAdapter;
    // One live code per person, stored as its hash with the tries used.
    await internal.deleteVerificationByIdentifier(eraseCodeIdentifier(user.id));
    await internal.createVerificationValue({
      identifier: eraseCodeIdentifier(user.id),
      value: `${await storedTokenHash(code)}:0`,
      expiresAt: new Date(Date.now() + CODE_TTL_SECONDS * 1000),
    });
    try {
      await options.mailer.send(codeMail(user.email, code, "delete-account"));
    } catch (err) {
      log.warn("erase code not sent", { error: err instanceof Error ? err.message : String(err) });
      return "failed";
    }
    return "sent";
  }

  /** Whether `code` is the person's live erase code. A wrong one uses a try; the fifth wrong one ends the code. */
  async function eraseCodeMatches(userId: string, code: string): Promise<"ok" | "wrong" | "expired" | "spent"> {
    const internal = (await auth.$context).internalAdapter;
    const identifier = eraseCodeIdentifier(userId);
    const row = await internal.findVerificationValue(identifier);
    if (!row || new Date(row.expiresAt) <= new Date()) return "expired";
    const [hash = "", used = "0"] = row.value.split(":");
    if (CODE_FORMAT.test(code) && constantTimeEqual(hash, await storedTokenHash(code))) {
      // Single use: only the caller that consumes the row goes on.
      return (await internal.consumeVerificationValue(identifier)) ? "ok" : "expired";
    }
    const tries = Number(used) + 1;
    if (tries >= CODE_ATTEMPTS) {
      await internal.deleteVerificationByIdentifier(identifier);
      return "spent";
    }
    await internal.updateVerificationByIdentifier(identifier, { value: `${hash}:${tries}` });
    return "wrong";
  }

  /** "You're the only owner of Acme and Beta": what stops an erase, as the account page says it. */
  function blockedMessage(blockers: readonly EraseBlocker[]): string {
    return `You're the only owner of ${andList(blockers.map((b) => b.name))}. Make someone else an owner, or delete ${blockers.length > 1 ? "them" : "it"}, first.`;
  }

  // Step one: a fresh code to the address on the account. Refused while the viewer is a workspace's only owner with others in it.
  app.post("/account/delete", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const blockers = await eraseBlockers((await auth.$context).adapter, user.id);
    if (blockers.length) return renderAccount(c, blockedMessage(blockers), 409, "erase");
    const sent = await sendEraseCode(c, user);
    const resend = (await form(c)).resend === "1";
    if (sent === "limited") return tooManyPage();
    if (sent === "failed") return deleteAccountPage({ email: user.email, error: CODE_NOT_SENT }, 502);
    // A second request inside the minute sends nothing; the first code still works.
    if (sent === "wait") return deleteAccountPage({ email: user.email, ...(resend ? { error: WAIT_TO_RESEND } : {}) }, resend ? 429 : 200);
    return deleteAccountPage({ email: user.email, sent: resend });
  });

  // Step two: the code, then the erase (auth.ts eraseAccount). The answer clears the session cookie.
  app.post("/account/delete/confirm", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/");
    if (user instanceof Response) return user;
    const code = ((await form(c)).code ?? "").trim();
    if (await guessesExhausted(c, "erase", user.id, user.id)) return tooManyPage();
    const checked = await eraseCodeMatches(user.id, code);
    if (checked !== "ok") {
      await guessFailed(c, "erase", user.id, user.id);
      const error = checked === "wrong" ? WRONG_CODE : checked === "spent" ? "Too many tries. Send a new code." : "That code has expired. Send a new one.";
      return deleteAccountPage({ email: user.email, error }, checked === "spent" ? 429 : 400);
    }
    try {
      const { headers } = await auth.api.eraseAccount({ body: { userId: user.id }, headers: c.req.raw.headers, returnHeaders: true });
      publishSoon(c);
      return withCookies(accountDeletedPage(), headers.getSetCookie());
    } catch (err) {
      const blockers = err instanceof APIError ? (err.body as { blockers?: EraseBlocker[] } | undefined)?.blockers : undefined;
      if (blockers?.length) return renderAccount(c, blockedMessage(blockers), 409, "erase");
      throw err;
    }
  });

  /** The signed-in, verified viewer and their role in the org named in the path, or the response refusing them. */
  async function orgViewer(c: Context, then = "", orgSlug?: string) {
    const slug = orgSlug ?? c.req.param("org") ?? "";
    const user = await verifiedUser(c, `/orgs/${encodeURIComponent(slug)}${then}`);
    if (user instanceof Response) return user;
    const db = (await auth.$context).adapter;
    const org = await findOrg(db, slug);
    const claim = org ? await findOrgClaim(db, org.id, user.id) : undefined;
    // Same answer whether the org does not exist or the viewer is not in it.
    if (!org || !claim || claim.role === "app") return forbiddenPage(NOT_MEMBER);
    return { db, user, org, role: claim.role as Role };
  }

  type Viewer = Exclude<Awaited<ReturnType<typeof orgViewer>>, Response>;

  async function renderOrg(v: Viewer, error?: string, status = 200) {
    const org = { slug: v.org.slug, name: v.org.name, personal: isPersonal(v.org.metadata) };
    const manager = isManager(v.role);
    // Two-step status and last activity are for owners and admins only (Ingot 03 members table).
    const facts = manager ? await memberFacts(auth.security.db, v.org.id) : undefined;
    const members = (await listMembers(v.db, v.org.id)).map((m) => {
      const f = facts?.get(m.userId);
      return {
        ...m,
        editable: manager && (m.role !== "owner" || v.role === "owner"),
        ...(f ? { twoFactor: f.twoFactor, ...(f.lastActive ? { lastActive: f.lastActive } : {}) } : {}),
      };
    });
    const invitations = manager
      ? (await pendingInvitations(v.db, v.org.id)).map((i) => ({ id: i.id, email: i.email, role: isRole(i.role) ? i.role : "member" }))
      : [];
    // Every member sees which apps can act in the org; only owners and admins remove them.
    const apps = [];
    for (const i of await listInstallations(v.db, v.org.id)) {
      const known = await findApp(v.db, i.appId);
      // Owners and admins see tool changes waiting for them (ADR 0026), described from the pin to the app's current declaration.
      const tools = manager && known ? await installedTools(i, known.mcpTools ?? []) : undefined;
      const describe = (d?: ToolPolicyDeclaration) => (d ? [d.effect, d.irreversible ? "irreversible" : "", ...(d.areas ?? []), typeof d.environment === "string" ? d.environment : d.environment ? `environment from ${d.environment.argument}` : ""].filter(Boolean).join(", ") : undefined);
      const pending = tools?.pending.length
        ? { digest: tools.digest, changes: tools.pending.map((p) => ({ tool: p.tool, kind: p.kind, ...(p.from ? { from: describe(p.from) } : {}), ...(p.to ? { to: describe(p.to) } : {}) })) }
        : undefined;
      apps.push({ appId: i.appId, name: known?.name ?? i.appId, ...(pending ? { pending } : {}) });
    }
    const owners = members.filter((m) => m.role === "owner").length;
    const agents = await listOrgAgents(v.db, v.org.id);
    // Teams (ADR 0042): never in a personal workspace; members see the teams, owners and admins change them.
    const names = new Map(members.map((m) => [m.userId, m.name || m.email]));
    const teams = org.personal
      ? []
      : (await listTeams(auth.security.db, v.org.id)).map((t) => ({ id: t.id, name: t.name, members: t.members.map((id) => ({ userId: id, name: names.get(id) ?? "" })) }));
    return orgPage(
      {
        org,
        assignable: assignableRoles(v.role),
        canLeave: !leaveRefusal(v.role, owners),
        members,
        invitations,
        apps,
        agents,
        teams,
        canManageTeams: manager && !org.personal,
        activity: !!options.activity,
        gateway: !!options.autonomy,
        canDelete: v.role === "owner" && !org.personal,
        cards: Boolean(options.cards) && manager && !org.personal,
        connections: Boolean(options.connections),
        wallet: Boolean(options.wallet),
        ...(error ? { error } : {}),
      },
      status,
    );
  }

  /** A state-changing post on an org page: same origin, a member, then `act`. */
  function orgPost(path: string, act: (c: Context, v: Viewer, f: Record<string, string>) => Promise<Response | string | undefined>) {
    app.post(`/orgs/:org/${path}`, async (c) => {
      if (!sameOrigin(c)) return c.text("forbidden", 403);
      const v = await orgViewer(c);
      if (v instanceof Response) return v;
      const result = await act(c, v, await form(c));
      if (result instanceof Response) return result;
      if (typeof result === "string") return renderOrg(v, result, result === NOT_MEMBER ? 404 : 403);
      return seeOther(`/orgs/${encodeURIComponent(v.org.slug)}`, []);
    });
  }

  // The native dashboard uses the same first-agent operation as the
  // registered web client. The session and live role come from orgPost.
  // This form cannot request grants, send invitations or rename a workspace.
  orgPost("agents/first", async (c, v, f) => {
    if (!isManager(v.role)) return forbiddenPage(NOT_MANAGER);
    const back = "/dashboard/agents?org=" + encodeURIComponent(v.org.slug);
    const name = f.name?.trim() ?? "";
    const orb = AGENT_COLORS.findIndex(color=>color===f.color);
    if (!name || name.length>SETUP_AGENT_NAME_MAX || orb<0) return seeOther(back, []);
    if ((await listOrgAgents(v.db,v.org.id)).length) return seeOther(back, []);
    if (v.org.name.length>SETUP_NAME_MAX || v.org.name.trim()!==v.org.name) {
      return renderOrg(v,"Choose a workspace name of up to " + SETUP_NAME_MAX + " characters before registering an agent.",400);
    }
    const deps = { db:v.db, security:auth.security, mailer:options.mailer, issuer, mcpOrigin };
    const {client} = await readSetup(deps,v.org);
    try {
      const {state} = await saveSetup(deps,{
        userId:v.user.id, name:v.user.name, role:v.role, org:v.org, scopes:[],
      }, {workspaceName:v.org.name, products:[], invites:[], agent:{name,orb}, client}, "accounts:first-agent");
      publishSoon(c);
      return seeOther(back + (state.agent ? "&agent=" + encodeURIComponent(state.agent.id) : ""), []);
    } catch (err) {
      if (!(err instanceof SetupRefused)) throw err;
      if (err.status === 409) return seeOther(back, []);
      return renderOrg(v,"We could not register the agent. Review your workspace and try again.",err.status);
    }
  });
  orgPost("agents/color", async (c, v, f) => {
    if (!isManager(v.role)) return forbiddenPage(NOT_MANAGER);
    const parsed = AgentColorInput.safeParse({color:f.color});
    if (!parsed.success || !f.agent) return renderOrg(v,"Choose an agent and a colour.",400);
    try {
      await setAgentColor(v.db,auth.security,v.org,{agentId:f.agent, color:parsed.data.color, by:v.user.id});
    } catch (err) {
      if (!(err instanceof AgentColorRefused)) throw err;
      return renderOrg(v,"This agent is no longer available.",err.status);
    }
    publishSoon(c);
    return seeOther("/dashboard/agents?org=" + encodeURIComponent(v.org.slug) + "&agent=" + encodeURIComponent(f.agent), []);
  });

  /** A Better Auth call that failed, as the page's error. */
  async function refused(v: Viewer, call: AuthCall) {
    return call.status >= 400 ? renderOrg(v, errorMessage(call.json), 400) : undefined;
  }

  // ---- messaging: text your agents from your own phone (messaging.ts, ADR 0037)

  const MESSAGING_REFUSED: Record<string, string> = {
    invalid_address: "That address doesn't work for that app",
    already_linked: "That's already linked",
    too_many_handles: "Remove one first",
    channel_unavailable: "That app isn't available yet",
    not_ready: "Send the first code, then enter the one you get back",
    code_expired: "That code expired. Remove it and start again.",
    too_many_attempts: "Too many tries. Remove it and start again.",
    wrong_code: "That code isn't right",
    handle_taken: "That's linked to another account",
    not_verified: "Finish linking it first",
    invalid_time_zone: "That time zone isn't known",
    not_routed: "Choose an agent there first",
    not_found: "That's gone",
    provider_unavailable: "Messaging is unavailable right now",
  };

  /** The person's workspaces they are a member of, personal first. */
  async function messagingOrgs(userId: string) {
    const db = (await auth.$context).adapter;
    const out: { id: string; slug: string; name: string; personal: boolean; role: MemberRole }[] = [];
    for (const o of await listUserOrgs(db, userId)) {
      const claim = await findOrgClaim(db, o.id, userId);
      if (claim && isMemberRole(claim.role)) out.push({ id: o.id, slug: o.slug, name: o.name, personal: o.personal, role: claim.role });
    }
    return out;
  }

  /** The service's manage API as the person, in one of their workspaces (handles are the person's in all of them). */
  async function messagingAs(user: { id: string }, org: { id: string; slug: string; name: string; role: MemberRole }) {
    const { token } = await auth.api.messagingToken({ body: { org: { id: org.id, slug: org.slug, name: org.name }, person: { id: user.id, role: org.role } } });
    return messagingManager(options.messaging!, token);
  }

  async function renderMessaging(user: { id: string }, opts: { error?: string; notice?: string; status?: number } = {}) {
    const orgs = await messagingOrgs(user.id);
    const db = (await auth.$context).adapter;
    let state;
    try {
      state = orgs[0] ? await (await messagingAs(user, orgs[0])).state() : undefined;
    } catch (err) {
      log.warn("messaging unavailable", { error: err instanceof Error ? err.message : "failed" });
    }
    if (!state) return messagingPage({ unavailable: true, channels: [], handles: [], workspaces: [], ...(opts.error ? { error: opts.error } : {}) }, opts.status ?? 503);
    const routes = new Map(state.routes.map((r) => [r.org, r]));
    const workspaces = [];
    for (const o of orgs) {
      // Slack is added to a shared workspace by its owners and admins; a failed read only hides the control.
      let slack: { name?: string; id?: string } | undefined;
      if (!o.personal && isManager(o.role)) {
        try {
          const i = await (await messagingAs(user, o)).installs();
          const bound = i.installs.find((x) => x.provider === "slack");
          if (bound || i.providers.includes("slack")) slack = bound ? { name: bound.name || "Slack", id: bound.id } : {};
        } catch (err) {
          log.warn("messaging installs unavailable", { error: err instanceof Error ? err.message : "failed" });
        }
      }
      const agents = (await listOrgAgents(db, o.id)).filter((a) => !a.revoked).map((a) => ({ id: a.agentId, name: a.name }));
      const r = routes.get(o.id);
      workspaces.push({
        slug: o.slug,
        name: o.name,
        personal: o.personal,
        agents,
        ...(r?.destination.startsWith("agent:") ? { agent: r.destination.slice(6) } : {}),
        approvals: r?.approvals ?? false,
        isDefault: state.defaultOrg === o.id,
        ...(slack ? { slack } : {}),
      });
    }
    return messagingPage(
      {
        unavailable: false,
        channels: state.channels,
        handles: state.handles,
        workspaces,
        ...(state.quietHours ? { quietHours: state.quietHours } : {}),
        ...(opts.error ? { error: opts.error } : {}),
        ...(opts.notice ? { notice: opts.notice } : {}),
      },
      opts.status ?? 200,
    );
  }

  /** One change on the Messaging page: posted from this origin, by a signed-in person, then the page again. */
  function messagingPost(path: string, act: (ctx: { user: { id: string }; f: Record<string, string>; orgs: Awaited<ReturnType<typeof messagingOrgs>> }) => Promise<string | void>) {
    app.post(path, async (c) => {
      if (!options.messaging) return c.notFound();
      if (!sameOrigin(c)) return c.text("forbidden", 403);
      const user = await verifiedUser(c, "/messaging");
      if (user instanceof Response) return user;
      const f = await form(c);
      const orgs = await messagingOrgs(user.id);
      if (!orgs.length) return renderMessaging(user, { error: NOT_MEMBER, status: 403 });
      try {
        const done = await act({ user, f, orgs });
        return done ? renderMessaging(user, { notice: done }) : seeOther("/messaging", []);
      } catch (err) {
        if (err instanceof MessagingRefused) return renderMessaging(user, { error: MESSAGING_REFUSED[err.code] ?? MESSAGING_REFUSED.provider_unavailable, status: err.status >= 500 ? 503 : 400 });
        throw err;
      }
    });
  }

  /** Where Slack's install sends the person back (messaging slack.ts): one short line for each outcome. */
  const SLACK_RESULT: Record<string, { error?: string; notice?: string }> = {
    installed: { notice: "Slack added" },
    taken: { error: "That Slack workspace is already added to another workspace" },
    expired: { error: "That took too long. Try again." },
    cancelled: { error: "Slack wasn't added" },
    unsupported: { error: "Add Slack to one Slack workspace, not a whole Enterprise Grid" },
    failed: { error: "Slack couldn't be added. Try again." },
  };

  app.get("/messaging", async (c) => {
    if (!options.messaging) return c.notFound();
    const user = await verifiedUser(c, "/messaging");
    if (user instanceof Response) return user;
    const slack = c.req.query("slack");
    return renderMessaging(user, slack ? (SLACK_RESULT[slack] ?? SLACK_RESULT.failed!) : {});
  });

  // Add to Slack: an owner or admin of the workspace is sent to Slack's consent page, and comes back to /messaging?slack=.
  app.post("/messaging/slack", async (c) => {
    if (!options.messaging) return c.notFound();
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/messaging");
    if (user instanceof Response) return user;
    const f = await form(c);
    const o = (await messagingOrgs(user.id)).find((x) => x.slug === f.org);
    if (!o || o.personal || !isManager(o.role)) return renderMessaging(user, { error: MESSAGING_REFUSED.not_found, status: 403 });
    try {
      const url = await (await messagingAs(user, o)).startInstall("slack");
      // Only Slack's own consent page; anything else the service answers is refused.
      if (!url.startsWith("https://slack.com/")) throw new MessagingRefused(502, "provider_unavailable");
      return c.redirect(url, 303);
    } catch (err) {
      if (err instanceof MessagingRefused) return renderMessaging(user, { error: MESSAGING_REFUSED[err.code] ?? MESSAGING_REFUSED.provider_unavailable, status: err.status >= 500 ? 503 : 400 });
      throw err;
    }
  });

  // Disconnect Slack: an owner or admin removes the Slack workspace bound to theirs; the service revokes Slack's token.
  app.post("/messaging/slack/remove", async (c) => {
    if (!options.messaging) return c.notFound();
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const user = await verifiedUser(c, "/messaging");
    if (user instanceof Response) return user;
    const f = await form(c);
    const o = (await messagingOrgs(user.id)).find((x) => x.slug === f.org);
    if (!o || o.personal || !isManager(o.role) || !/^[A-Za-z0-9_-]{1,64}$/.test(f.install ?? "")) return renderMessaging(user, { error: MESSAGING_REFUSED.not_found, status: 403 });
    try {
      await (await messagingAs(user, o)).removeInstall("slack", f.install!);
      return renderMessaging(user, { notice: "Slack disconnected" });
    } catch (err) {
      if (err instanceof MessagingRefused) return renderMessaging(user, { error: MESSAGING_REFUSED[err.code] ?? MESSAGING_REFUSED.provider_unavailable, status: err.status >= 500 ? 503 : 400 });
      throw err;
    }
  });

  const handleId = (f: Record<string, string>) => {
    if (!/^hdl_[0-9a-z]{26}$/.test(f.handle ?? "")) throw new MessagingRefused(404, "not_found");
    return f.handle!;
  };
  const workspace = (orgs: Awaited<ReturnType<typeof messagingOrgs>>, slug: string | undefined) => {
    const o = orgs.find((x) => x.slug === slug);
    if (!o) throw new MessagingRefused(404, "not_found");
    return o;
  };

  messagingPost("/messaging/handles", async ({ user, f, orgs }) => {
    const channel = MessagingChannel.safeParse(f.channel);
    if (!channel.success) throw new MessagingRefused(400, "channel_unavailable");
    await (await messagingAs(user, orgs[0]!)).add({ channel: channel.data, ...(f.address?.trim() ? { address: f.address.trim() } : {}) });
  });
  messagingPost("/messaging/confirm", async ({ user, f, orgs }) => {
    await (await messagingAs(user, orgs[0]!)).confirm(handleId(f), f.code ?? "");
    return "Linked";
  });
  messagingPost("/messaging/remove", async ({ user, f, orgs }) => {
    await (await messagingAs(user, orgs[0]!)).remove(handleId(f));
  });
  messagingPost("/messaging/primary", async ({ user, f, orgs }) => {
    await (await messagingAs(user, orgs[0]!)).update(handleId(f), { primary: true });
  });
  messagingPost("/messaging/approvals", async ({ user, f, orgs }) => {
    await (await messagingAs(user, orgs[0]!)).update(handleId(f), { approvals: f.approvals === "on" });
  });
  messagingPost("/messaging/quiet", async ({ user, f, orgs }) => {
    const m = await messagingAs(user, orgs[0]!);
    if (f.off === "1") return void (await m.quietHours(null));
    const q = QuietHours.safeParse({ start: f.start, end: f.end, timeZone: (f.timeZone ?? "").trim() });
    if (!q.success) throw new MessagingRefused(400, "invalid_time_zone");
    await m.quietHours(q.data);
  });
  messagingPost("/messaging/route", async ({ user, f, orgs }) => {
    const o = workspace(orgs, f.org);
    const m = await messagingAs(user, o);
    if (!f.agent) return void (await m.route(null, false));
    // Only an active agent of that workspace; the id never comes from anywhere else.
    const agent = (await listOrgAgents((await auth.$context).adapter, o.id)).find((a) => a.agentId === f.agent && !a.revoked);
    if (!agent) throw new MessagingRefused(404, "not_found");
    await m.route({ kind: "agent", id: agent.agentId }, f.approvals === "on");
  });
  messagingPost("/messaging/default", async ({ user, f, orgs }) => {
    await (await messagingAs(user, workspace(orgs, f.org))).makeDefault();
  });

  app.get("/orgs/:org", async (c) => {
    const v = await orgViewer(c);
    return v instanceof Response ? v : renderOrg(v);
  });

  // ---- activity: the org's events as they happen (activity.ts, specs/console.md)

  /** A bus token for the viewer's org, signed here; it never reaches the browser. */
  async function consoleBusToken(v: Viewer): Promise<string> {
    const { token } = await auth.api.consoleBusToken({ body: { org: { id: v.org.id, slug: v.org.slug, name: v.org.name } } });
    return token;
  }

  /** The newest events as page rows, app ids named by their installed app. Undefined when the bus cannot be read. */
  async function activityRowsFor(v: Viewer, token: string) {
    if (!options.activity) return undefined;
    const items = await readActivity(options.activity, token);
    if (!items) return undefined;
    const names = new Map<string, string>();
    for (const i of await listInstallations(v.db, v.org.id)) names.set(i.appId, (await findApp(v.db, i.appId))?.name ?? i.appId);
    return items.map((i) => {
      const app = sourceApp(i.source);
      return {
        id: i.id,
        what: i.type.split(".").slice(3).join("."),
        subject: i.subject ?? null,
        app: names.get(app) ?? app,
        time: i.time,
        actortype: i.actortype,
        traceId: i.traceId ?? null,
      };
    });
  }

  app.get("/orgs/:org/activity", async (c) => {
    const v = await orgViewer(c, "/activity");
    if (v instanceof Response) return v;
    const opts = options.activity;
    const token = opts ? await consoleBusToken(v) : undefined;
    const [rows, live] = token ? await Promise.all([activityRowsFor(v, token), liveUrl(opts!, token, v.org.id)]) : [undefined, undefined];
    return activityPage({
      org: v.org,
      rows: rows ?? [],
      unavailable: !rows,
      ...(live && opts?.feed ? { live: { url: live, origin: opts.feed.origin } } : {}),
      max: ACTIVITY_LIMIT,
      pollMs: ACTIVITY_POLL_MS,
    });
  });

  // What the page's script refetches on every nudge or poll: membership is checked again each time.
  app.get("/orgs/:org/activity/feed", async (c) => {
    const v = await orgViewer(c, "/activity");
    if (v instanceof Response) return v;
    const rows = options.activity ? await activityRowsFor(v, await consoleBusToken(v)) : undefined;
    return rows ? activityFragment(rows) : c.text("activity unavailable", 503);
  });

  app.get("/assets/activity.js", () =>
    new Response(ACTIVITY_SCRIPT, {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" },
    }),
  );

  // ---- connections: apps connected once for the account (connections.ts, ADR 0035)

  /** Who a connections call is for: the person at the page, or the person a JSON route's token names. */
  type ConnectionsViewer = { db: Viewer["db"]; user: { id: string }; org: { id: string; slug: string; name: string }; role: Role };

  /** The service's manage API as the viewer: a token signed here, naming them and their role. */
  async function connectionsFor(v: ConnectionsViewer) {
    const { token } = await auth.api.connectionsToken({
      body: { org: { id: v.org.id, slug: v.org.slug, name: v.org.name }, person: { id: v.user.id, role: v.role } },
    });
    return connectionsManager(options.connections!, token);
  }

  const CONNECTIONS_REFUSED: Record<string, string> = {
    forbidden: "You can't change that",
    not_found: "That connection is gone",
    invalid_grant: "A personal connection can be used only by apps and agents",
    unknown_toolkit: "That app can't be connected",
    provider_unavailable: "Connecting is unavailable right now",
  };

  /**
   * The connections the viewer may see, in words, or undefined when the service cannot be read.
   * Every name comes from here (people, installed apps, the org's agents); ids never show.
   */
  async function connectionRows(v: ConnectionsViewer): Promise<{ instantEnabled: boolean; rows: ConnectionRow[] } | undefined> {
    let state;
    try {
      state = await (await connectionsFor(v)).state();
    } catch (err) {
      log.warn("connections unavailable", { orgId: v.org.id, error: err instanceof Error ? err.message : "failed" });
      return undefined;
    }
    const db = v.db;
    const admin = isManager(v.role);
    const members = await listMembers(db, v.org.id);
    const people = new Map(members.map((m) => [m.userId, m.name || m.email]));
    const apps = new Map<string, string>();
    for (const i of await listInstallations(db, v.org.id)) apps.set(i.appId, (await findApp(db, i.appId))?.name ?? i.appId);
    const agents = new Map(
      (await db.findMany<{ agentId: string; name: string; status: string }>({ model: "agentPrincipal", where: [{ field: "organizationId", value: v.org.id }] }))
        .filter((a) => a.status === AGENT_STATUS.active)
        .map((a) => [a.agentId, a.name]),
    );
    const label = (g: Grantee) =>
      g.kind === "members" ? "Everyone in the workspace" : g.kind === "person" ? (people.get(g.id) ?? "Former member") : g.kind === "app" ? (apps.get(g.id) ?? g.id) : (agents.get(g.id) ?? "Removed agent");
    const candidates: Grantee[] = [
      { kind: "members" },
      ...members.filter((m) => m.userId !== v.user.id).map((m) => ({ kind: "person" as const, id: m.userId })),
      ...[...apps.keys()].map((id) => ({ kind: "app" as const, id })),
      ...[...agents.keys()].map((id) => ({ kind: "agent" as const, id })),
    ];
    const rows = state.connections
      .filter((x: ConnectionView) => x.status !== "revoked")
      .map((x: ConnectionView): ConnectionRow => {
        const mine = x.owner.kind === "person" && x.owner.id === v.user.id;
        const taken = new Set(x.grants.map(granteeKey));
        return {
          id: x.id,
          toolkit: x.toolkit,
          name: catalogToolkit(x.toolkit)?.name ?? x.toolkit,
          ...(x.label ? { account: x.label } : {}),
          owner: x.owner.kind === "org" ? "Workspace" : mine ? "You" : (people.get(x.owner.id) ?? "Former member"),
          ownerKind: x.owner.kind === "org" ? "workspace" : mine ? "me" : "member",
          direct: x.direct === true,
          createdAt: x.createdAt,
          status: x.status,
          token: x.token ?? "provider",
          ...(x.lastUsedAt !== undefined ? { lastUsedAt: x.lastUsedAt } : {}),
          manageable: admin || mine,
          grants: x.grants.map((g) => ({ key: granteeKey(g), label: label(g) })),
          options: candidates.filter((g) => grantAllowed(x.owner, g) && !taken.has(granteeKey(g))).map((g) => ({ key: granteeKey(g), label: label(g) })),
        };
      });
    return { instantEnabled: state.instantEnabled, rows };
  }

  /** Where "Back to" goes: an installed app's registered host, or nowhere (connections.ts `returnTarget`). */
  async function backFor(v: Viewer, returnTo: string | undefined) {
    return returnTarget(v.db, (await listInstallations(v.db, v.org.id)).map((i) => i.appId), returnTo);
  }

  async function renderConnections(v: Viewer, opts: { returnTo?: string; toolkit?: string; longLivedOnly?: boolean; error?: string; status?: number } = {}) {
    const { error, status = 200 } = opts;
    const back = await backFor(v, opts.returnTo);
    const toolkits = CONNECTIONS_CATALOG.filter((k) => k.kind === "connect").map((k) => ({ slug: k.slug, name: k.name }));
    const admin = isManager(v.role);
    const base = { org: { slug: v.org.slug, name: v.org.name }, admin, toolkits, ...(back ? { back } : {}), ...(opts.toolkit ? { selected: opts.toolkit } : {}), ...(error ? { error } : {}) };
    const read = await connectionRows(v);
    if (!read) return connectionsPage({ ...base, unavailable: true, connections: [] }, status);
    const instant = admin ? { enabled: read.instantEnabled, names: CONNECTIONS_CATALOG.filter((k) => k.kind === "instant").map((k) => k.name) } : undefined;
    return connectionsPage({ ...base, unavailable: false, connections: read.rows, ...(opts.longLivedOnly ? { longLivedOnly: true } : {}), ...(instant ? { instant } : {}) }, status);
  }

  /** One connection's page, or the list (with the error) when it is gone or cannot be read. */
  async function renderConnection(v: Viewer, id: string, opts: { returnTo?: string; error?: string; status?: number } = {}) {
    const read = await connectionRows(v);
    const row = read?.rows.find((r) => r.id === id);
    if (!row) return renderConnections(v, { ...(opts.returnTo ? { returnTo: opts.returnTo } : {}), ...(read ? { error: opts.error ?? CONNECTIONS_REFUSED.not_found, status: 404 } : {}) });
    const back = await backFor(v, opts.returnTo);
    // A workspace's Cloudflare connection: its admins see where to point its alerts (ADR 0046).
    let webhook: { url: string; secret: string } | undefined;
    if (row.toolkit === "cloudflare" && row.owner === "Workspace" && row.status === "active" && isManager(v.role)) {
      webhook = await (await connectionsFor(v)).webhook(id).catch(() => undefined);
    }
    return connectionPage(
      { org: { slug: v.org.slug, name: v.org.name }, connection: row, ...(back ? { back } : {}), ...(opts.error ? { error: opts.error } : {}), ...(webhook ? { webhook } : {}) },
      opts.status ?? 200,
    );
  }

  const connectionsPath = (v: Viewer, id?: string, returnTo?: string) => {
    const to = new URL(`/orgs/${encodeURIComponent(v.org.slug)}/connections${id ? `/${encodeURIComponent(id)}` : ""}`, origin);
    if (returnTo) to.searchParams.set("return_to", returnTo);
    return to.pathname + to.search;
  };

  app.get("/orgs/:org/connections", async (c) => {
    if (!options.connections) return c.notFound();
    const v = await orgViewer(c, "/connections");
    if (v instanceof Response) return v;
    const returnTo = c.req.query("return_to");
    const toolkit = c.req.query("toolkit");
    const longLivedOnly = c.req.query("lifetime") === "long";
    return renderConnections(v, { ...(returnTo ? { returnTo } : {}), ...(toolkit ? { toolkit } : {}), ...(longLivedOnly ? { longLivedOnly } : {}) });
  });

  /** Back from the provider's consent screen: the page reads the connection's state again. */
  app.get("/orgs/:org/connections/return", async (c) => {
    if (!options.connections) return c.notFound();
    const v = await orgViewer(c, "/connections");
    if (v instanceof Response) return v;
    return seeOther(connectionsPath(v, undefined, c.req.query("return_to")), []);
  });

  const LINK_REFUSED: Record<string, string> = {
    denied: "Connecting was cancelled",
    mismatch: "That installation isn't yours to connect. Start again from here.",
    expired: "Connecting took too long. Start again.",
    already_connected: "That account is already connected",
    provider_unavailable: "The platform didn't answer. Try again.",
  };

  /**
   * Back from GitHub, Vercel or Cloudflare (ADR 0045). The person at this browser must be the
   * one who started, with the state their cookie holds; the service proves what the platform
   * sent before the connection becomes active. A next step (GitHub's authorization) goes
   * straight on, keeping the cookie.
   */
  app.get("/connections/link/:toolkit{github|vercel|cloudflare}", async (c) => {
    if (!options.connections) return c.notFound();
    const cookie = readLinkCookie(c.req.header("cookie"));
    if (!cookie) return seeOther("/", [CLEAR_LINK_COOKIE]);
    const v = await orgViewer(c, "/connections", cookie.org);
    if (v instanceof Response) return v;
    const done = (opts: { error?: string; status?: number; id?: string } = {}) => {
      const to = connectionsPath(v, opts.id, cookie.returnTo);
      if (!opts.error) return seeOther(to, [CLEAR_LINK_COOKIE]);
      return renderConnections(v, { ...(cookie.returnTo ? { returnTo: cookie.returnTo } : {}), error: opts.error, status: opts.status ?? 400 }).then((r) => {
        r.headers.append("set-cookie", CLEAR_LINK_COOKIE);
        return r;
      });
    };
    // Connected through the provider adapter instead (no direct connector configured): just look again.
    if (!cookie.state) return done();
    const redirectUri = new URL(`/connections/link/${c.req.param("toolkit")}`, origin).toString();
    try {
      const answer = await (await connectionsFor(v)).link(cookie.connection, { state: cookie.state, redirectUri, params: linkParams(c.req.query()) });
      if (answer.kind === "next") return seeOther(answer.url, []);
      if (answer.kind === "linked") return done({ id: cookie.connection });
      return done({ error: LINK_REFUSED[answer.reason] ?? "That didn't work. Try again." });
    } catch (err) {
      if (!(err instanceof ConnectionsRefused)) throw err;
      return done({ error: CONNECTIONS_REFUSED[err.code] ?? "That didn't work. Try again.", status: err.status >= 500 ? 503 : 400 });
    }
  });

  app.get("/orgs/:org/connections/:id{con_[0-9a-z]{26}}", async (c) => {
    if (!options.connections) return c.notFound();
    const v = await orgViewer(c, "/connections");
    if (v instanceof Response) return v;
    const returnTo = c.req.query("return_to");
    return renderConnection(v, c.req.param("id"), returnTo ? { returnTo } : {});
  });

  /**
   * A change on a connections page: same origin, a member, then `act`. It lands on the list, or on
   * the connection's own page for a change to who uses it. Errors re-render that page.
   */
  function connectionsPost(path: string, onConnection: boolean, act: (v: Viewer, f: Record<string, string>) => Promise<Response | undefined>) {
    app.post(`/orgs/:org/connections/${path}`, async (c) => {
      if (!options.connections) return c.notFound();
      if (!sameOrigin(c)) return c.text("forbidden", 403);
      const v = await orgViewer(c, "/connections");
      if (v instanceof Response) return v;
      const f = await form(c);
      const id = onConnection ? f.connection : undefined;
      try {
        return (await act(v, f)) ?? seeOther(connectionsPath(v, id, f.return_to), []);
      } catch (err) {
        if (!(err instanceof ConnectionsRefused)) throw err;
        const opts = { ...(f.return_to ? { returnTo: f.return_to } : {}), error: CONNECTIONS_REFUSED[err.code] ?? "That didn't work. Try again.", status: err.status >= 500 ? 503 : err.status === 404 ? 404 : 400 };
        return id ? renderConnection(v, id, opts) : renderConnections(v, opts);
      }
    });
  }

  connectionsPost("connect", false, async (v, f) => {
    const owner = f.owner === "org" ? "org" : "person";
    const toolkit = f.toolkit ?? "";
    if (isDirectToolkit(toolkit)) {
      // A developer platform returns to the one URL registered with it, so a cookie carries the org,
      // the connection and the state only this browser holds (ADR 0045).
      const r = await (await connectionsFor(v)).connect({ toolkit, owner, callbackUrl: new URL(`/connections/link/${toolkit}`, origin).toString() });
      return seeOther(r.redirectUrl, [linkCookie({ org: v.org.slug, connection: r.connection.id, state: r.state, returnTo: f.return_to })]);
    }
    const callback = new URL(`/orgs/${encodeURIComponent(v.org.slug)}/connections/return`, origin);
    if (f.return_to) callback.searchParams.set("return_to", f.return_to);
    const r = await (await connectionsFor(v)).connect({ toolkit, owner, callbackUrl: callback.toString() });
    return seeOther(r.redirectUrl, []);
  });
  connectionsPost("disconnect", false, async (v, f) => {
    await (await connectionsFor(v)).disconnect(f.connection ?? "");
    return undefined;
  });
  connectionsPost("grant", true, async (v, f) => {
    const g = parseGranteeKey(f.grantee ?? "");
    if (!g) throw new ConnectionsRefused(400, "invalid_grant");
    await (await connectionsFor(v)).grant(f.connection ?? "", g);
    return undefined;
  });
  connectionsPost("ungrant", true, async (v, f) => {
    const g = parseGranteeKey(f.grantee ?? "");
    if (!g) throw new ConnectionsRefused(400, "invalid_grant");
    await (await connectionsFor(v)).ungrant(f.connection ?? "", g);
    return undefined;
  });
  connectionsPost("instant", false, async (v, f) => {
    await (await connectionsFor(v)).setInstant(f.enabled === "true");
    return undefined;
  });

  // Apps used to have their own page; they are a section of the org page now.
  app.get("/orgs/:org/apps", (c) => c.redirect(`/orgs/${encodeURIComponent(c.req.param("org"))}`, 301));

  /** The org's member row by id, or undefined if it is not in this org. */
  async function memberIn(v: Viewer, memberId: string) {
    return (await listMembers(v.db, v.org.id)).find((m) => m.id === memberId);
  }

  async function ownerCount(v: Viewer) {
    return (await listMembers(v.db, v.org.id)).filter((m) => m.role === "owner").length;
  }

  orgPost("members/role", async (c, v, f) => {
    const target = await memberIn(v, f.member ?? "");
    if (!target) return NOT_MEMBER;
    if (!isRole(f.role)) return renderOrg(v, "Choose a role", 400);
    const refusal = roleChangeRefusal({ actor: v.role, target: target.role, to: f.role, owners: await ownerCount(v) });
    if (refusal) return refusal;
    const changed = await callAuth(c, "/organization/update-member-role", { memberId: target.id, role: f.role, organizationId: v.org.id });
    publishSoon(c);
    return refused(v, changed);
  });

  orgPost("members/remove", async (c, v, f) => {
    const target = await memberIn(v, f.member ?? "");
    if (!target) return NOT_MEMBER;
    const refusal = removalRefusal({ actor: v.role, target: target.role, owners: await ownerCount(v) });
    if (refusal) return refusal;
    // The hook ends their access and sessions in the workspace and publishes member.removed (auth.ts).
    const removed = await callAuth(c, "/organization/remove-member", { memberIdOrEmail: target.id, organizationId: v.org.id });
    publishSoon(c);
    return refused(v, removed);
  });

  // Leaving goes to the account page, not back to an org the viewer is no longer in.
  app.post("/orgs/:org/leave", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const v = await orgViewer(c);
    if (v instanceof Response) return v;
    const refusal = leaveRefusal(v.role, await ownerCount(v));
    if (refusal) return renderOrg(v, refusal, 403);
    // Leaving ends the person's app access, their other sessions in the workspace, and is published (auth.ts).
    const left = await callAuth(c, "/organization/leave", { organizationId: v.org.id });
    const failed = await refused(v, left);
    if (failed) return failed;
    publishSoon(c);
    return seeOther("/", left.cookies);
  });

  // Deleting a workspace: owners only, never a personal one, confirmed by typing its handle.
  // Better Auth's delete runs the cleanup and the event (auth.ts).
  app.post("/orgs/:org/delete", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const v = await orgViewer(c);
    if (v instanceof Response) return v;
    if (v.role !== "owner") return renderOrg(v, OWNER_ONLY, 403);
    if (isPersonal(v.org.metadata)) return renderOrg(v, "A personal workspace cannot be deleted", 400);
    if (((await form(c)).confirm ?? "").trim() !== v.org.slug) return renderOrg(v, "Type the workspace's handle to delete it", 400);
    const deleted = await callAuth(c, "/organization/delete", { organizationId: v.org.id });
    const failed = await refused(v, deleted);
    if (failed) return failed;
    publishSoon(c);
    return seeOther("/", deleted.cookies);
  });

  // The workspace's security audit log (audit.ts, specs/console.md "Audit log"): owners and admins only.
  app.get("/orgs/:org/audit", async (c) => {
    const v = await orgViewer(c, "/audit");
    if (v instanceof Response) return v;
    if (!isManager(v.role)) return forbiddenPage(NOT_MANAGER);
    const before = Number(c.req.query("before"));
    const page = await audit.forWorkspace(v.org.id, {
      ...(isPersonal(v.org.metadata) ? { personalOwner: v.user.id } : {}),
      ...(Number.isSafeInteger(before) && before > 0 ? { before } : {}),
    });
    const names = new Map((await listMembers(v.db, v.org.id)).map((m) => [m.userId, m.name || m.email]));
    names.set(v.user.id, v.user.name || v.user.email);
    const kind = auditKind(c.req.query("kind"));
    return auditPage({ org: v.org, entries: page.entries, names, ...(page.next ? { next: page.next } : {}), ...(kind ? { kind } : {}) });
  });

  // What agents asked of the gateway, and of people (autonomy.ts, specs/console.md "Autonomy"): owners and admins only.
  app.get("/orgs/:org/autonomy", async (c) => {
    const v = await orgViewer(c, "/autonomy");
    if (v instanceof Response) return v;
    if (!isManager(v.role)) return forbiddenPage(NOT_MANAGER);
    const days = autonomyPeriod(c.req.query("days"));
    const report = options.autonomy ? await readAutonomy(options.autonomy, v.org.id, days) : undefined;
    const names = new Map((await listOrgAgents(v.db, v.org.id)).map((a) => [a.agentId, a.name]));
    const decisions = options.autonomy ? await readDecisions(options.autonomy, v.org.id, { limit: 50 }) : undefined;
    const decisionNames = decisions && "rows" in decisions && decisions.rows.length ? await decisionNamesFor(v) : undefined;
    return autonomyPage({
      org: v.org,
      days,
      connected: Boolean(options.autonomy),
      names,
      ...(report ? { report } : {}),
      ...(decisions && !("notLogged" in decisions) ? { decisions } : {}),
      ...(decisionNames ? { decisionNames } : {}),
    });
  });

  /** Names for the agents, people and apps a decision log row names by id. */
  async function decisionNamesFor(v: Viewer): Promise<DecisionNames> {
    const apps = new Map<string, string>();
    for (const i of await listInstallations(v.db, v.org.id)) apps.set(i.appId, (await findApp(v.db, i.appId))?.name ?? i.appId);
    return {
      agents: new Map((await listOrgAgents(v.db, v.org.id)).map((a) => [a.agentId, a.name])),
      people: new Map((await listMembers(v.db, v.org.id)).map((m) => [m.userId, m.name || m.email])),
      apps,
    };
  }

  // One decision, explained (component 33): owners and admins, like the Autonomy page it opens from.
  app.get("/orgs/:org/autonomy/decisions/:id", async (c) => {
    const v = await orgViewer(c, `/autonomy/decisions/${encodeURIComponent(c.req.param("id"))}`);
    if (v instanceof Response) return v;
    if (!isManager(v.role)) return forbiddenPage(NOT_MANAGER);
    const found = options.autonomy ? await readDecision(options.autonomy, v.org.id, c.req.param("id")) : undefined;
    const back = { href: `/orgs/${encodeURIComponent(v.org.slug)}/autonomy`, label: "Autonomy" };
    if (found === "unavailable") return consoleNotice({ title: "Decision", line: "The decision log is unavailable right now.", status: 503, back });
    if (!found) return consoleNotice({ title: "Decision", line: "No such decision in this workspace.", status: 404, back });
    return decisionPage({ org: v.org, detail: found, names: await decisionNamesFor(v), now: Date.now() });
  });

  // The workspace wallet (wallet.ts, specs/console.md "Wallet"): owners and admins, read from billing.
  app.get("/orgs/:org/wallet", async (c) => {
    const v = await orgViewer(c, "/wallet");
    if (v instanceof Response) return v;
    if (!isManager(v.role)) return forbiddenPage(NOT_MANAGER);
    const overview = options.wallet ? await readWallet(options.wallet, v.org.id) : undefined;
    const names = await decisionNamesFor(v);
    return walletPage({ org: v.org, connected: Boolean(options.wallet), names, ...(overview ? { overview } : {}) });
  });

  // Held calls waiting on a person (ADR 0026): every member, since any of them may be asked. Answers are given in Govern.
  const approvals = async (c: Context, handle?: string) => {
    const v = await orgViewer(c, handle ? `/approvals/${encodeURIComponent(handle)}` : "/approvals");
    if (v instanceof Response) return v;
    const source = options.autonomy;
    const now = Date.now();
    const [queue, ended, selected, report] = source
      ? await Promise.all([
          readDecisions(source, v.org.id, { waiting: true, limit: 100 }),
          readDecisions(source, v.org.id, { limit: 100 }),
          handle ? readDecision(source, v.org.id, handle) : Promise.resolve(undefined),
          isManager(v.role) ? readAutonomy(source, v.org.id, 30) : Promise.resolve(undefined),
        ])
      : [{ notLogged: true } as const, { notLogged: true } as const, undefined, undefined];
    const recent = "rows" in ended ? ended.rows.filter((d) => d.decision === "require_approval" && d.handle && d.status && d.status !== "held").slice(0, 20) : [];
    return approvalsPage({
      org: v.org,
      connected: Boolean(source),
      queue,
      recent,
      ...(handle ? { selected: selected ?? "missing" } : {}),
      ...(report ? { report } : {}),
      names: await decisionNamesFor(v),
      now,
    });
  };
  app.get("/orgs/:org/approvals", (c) => approvals(c));
  app.get("/orgs/:org/approvals/:handle", (c) => approvals(c, c.req.param("handle")));

  // Cards (cards.ts, ADR 0036): a person's own, and a workspace's for its owners and admins.
  if (options.cards) {
    registerCardRoutes(app, {
      vault: options.cards,
      db: async () => (await auth.$context).adapter,
      verifiedUser,
      orgViewer,
      sameOrigin,
      form,
      seeOther: (url) => seeOther(url, []),
    });
  }

  orgPost("invite", async (c, v, f) => {
    const role = f.role ?? "member";
    if (!isRole(role)) return renderOrg(v, "Choose a role", 400);
    const refusal = inviteRefusal(v.role, role);
    if (refusal) return refusal;
    if (!(await allow(`invite:${v.user.id}`, INVITES_MAX, INVITES_WINDOW_SECONDS))) return tooManyPage();
    // `resend` refreshes a pending invitation to the same address instead of refusing it.
    const invited = await callAuth(c, "/organization/invite-member", { email: f.email ?? "", role, organizationId: v.org.id, resend: true });
    const failed = await refused(v, invited);
    if (failed) return failed;
    const inv = invited.json as { id: string; email: string };
    try {
      await options.mailer.send(invitationMail(inv.email, v.org.name, v.user.name, `${issuer}/invite/${encodeURIComponent(inv.id)}`));
    } catch {
      // Fail closed: an invitation nobody was told about is withdrawn, never logged.
      await callAuth(c, "/organization/cancel-invitation", { invitationId: inv.id });
      return renderOrg(v, "The invitation could not be sent", 502);
    }
    return undefined;
  });

  orgPost("invitations/cancel", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const inv = await findInvitation(v.db, f.invitation ?? "");
    if (!inv || inv.organizationId !== v.org.id) return NOT_MEMBER;
    return refused(v, await callAuth(c, "/organization/cancel-invitation", { invitationId: inv.id }));
  });

  // ---- teams (ADR 0042, teams.ts): owners and admins, never in a personal workspace

  function teamOrg(v: Viewer) {
    return { id: v.org.id, slug: v.org.slug, name: v.org.name, personal: isPersonal(v.org.metadata) };
  }

  orgPost("teams/create", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const made = await createTeam(auth.security, teamOrg(v), f.name ?? "", v.user.id, ipOf(c));
    publishSoon(c);
    return "refusal" in made ? renderOrg(v, made.refusal, 400) : undefined;
  });

  orgPost("teams/rename", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const refusal = await renameTeam(auth.security, teamOrg(v), f.team ?? "", f.name ?? "", v.user.id, ipOf(c));
    publishSoon(c);
    return refusal ? renderOrg(v, refusal, 400) : undefined;
  });

  orgPost("teams/delete", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const refusal = await deleteTeam(auth.security, teamOrg(v), f.team ?? "", v.user.id, ipOf(c));
    publishSoon(c);
    return refusal ? renderOrg(v, refusal, 400) : undefined;
  });

  orgPost("teams/add", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const refusal = await addTeamMember(auth.security, teamOrg(v), f.team ?? "", f.user ?? "", v.user.id, ipOf(c));
    publishSoon(c);
    return refusal ? renderOrg(v, refusal, 400) : undefined;
  });

  orgPost("teams/remove", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const refusal = await removeTeamMember(auth.security, teamOrg(v), f.team ?? "", f.user ?? "", v.user.id, ipOf(c));
    publishSoon(c);
    return refusal ? renderOrg(v, refusal, 400) : undefined;
  });

  orgPost("rename", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const name = (f.name ?? "").trim();
    if (!name) return renderOrg(v, "Enter a name", 400);
    return refused(v, await callAuth(c, "/organization/update", { organizationId: v.org.id, data: { name } }));
  });

  // An owner or admin accepts the tool declarations the app has now (ADR 0026), exactly as the page showed them.
  orgPost("apps/approve-tools", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const appId = f.app ?? "";
    const approved = await approveTools(v.db, { orgId: v.org.id, appId, digest: f.digest ?? "", by: v.user.id });
    if (!approved.ok) return approved.reason === "stale" ? renderOrg(v, "The app changed its tools again. Review the changes and approve again", 409) : undefined;
    const names = (kind: string) => approved.changes.filter((x) => x.kind === kind).map((x) => x.tool).join(" ");
    const installation = await findInstallation(v.db, v.org.id, appId);
    await record(c, {
      action: "installation.tools_approved",
      actorType: "user",
      actorId: v.user.id,
      organizationId: v.org.id,
      target: appId,
      detail: { installationId: installation?.id ?? null, digest: f.digest ?? "", added: names("added"), loosened: names("loosened"), tightened: names("tightened"), removed: names("removed") },
    });
    return undefined;
  });

  orgPost("apps/remove", async (c, v, f) => {
    if (!isManager(v.role)) return NOT_MANAGER;
    const appId = f.app ?? "";
    const installation = await removeInstallation(v.db, { orgId: v.org.id, appId, by: v.user.id });
    if (!installation) return undefined;
    await outbox.enqueue(v.org, ACCOUNTS_EVENT_TYPES.installationRemoved, accountsUrn("installation", installation.id), {
      org: v.org.id,
      appId,
      installationId: installation.id,
      generation: installation.generation,
      by: v.user.id,
    });
    await record(c, { action: "installation.removed", actorType: "user", actorId: v.user.id, organizationId: v.org.id, target: appId, detail: { installationId: installation.id } });
    publishSoon(c);
    return undefined;
  });

  // ---- invitations: the recipient, signed in with the invited and verified address, joins

  app.get("/invite/:id", async (c) => {
    const id = c.req.param("id");
    const user = await verifiedUser(c, `/invite/${encodeURIComponent(id)}`);
    if (user instanceof Response) return user;
    const found = await usableInvitation(id, user);
    if (found instanceof Response) return found;
    return invitePage({id:found.inv.id, orgName:found.org.name, email:user.email,
      role:isRole(found.inv.role) ? found.inv.role : "member"});
  });

  app.post("/invite/:id", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const id = c.req.param("id");
    const user = await verifiedUser(c, `/invite/${encodeURIComponent(id)}`);
    if (user instanceof Response) return user;
    const found = await usableInvitation(id, user);
    if (found instanceof Response) return found;
    const accepted = await callAuth(c, "/organization/accept-invitation", { invitationId: found.inv.id });
    if (accepted.status >= 400) return inviteRefusedPage(errorMessage(accepted.json), 400);
    return seeOther(`/dashboard?org=${encodeURIComponent(found.org.slug)}`, accepted.cookies);
  });

  /** A pending invitation addressed to this user, or the page saying why not. */
  async function usableInvitation(id: string, user: { id: string; email: string }) {
    const db = (await auth.$context).adapter;
    const inv = await findInvitation(db, id);
    const org = inv ? await findOrg(db, inv.organizationId) : undefined;
    if (!inv || !org) return inviteRefusedPage(INVITE_EXPIRED, 404);
    if (inv.email.toLowerCase() !== user.email.toLowerCase()) return inviteRefusedPage("This invitation is for a different email address", 403);
    // A repeat visit opens the joined workspace.
    if (await findOrgClaim(db, org.id, user.id)) return seeOther(`/dashboard?org=${encodeURIComponent(org.slug)}`, []);
    if (!isPending(inv)) return inviteRefusedPage(INVITE_EXPIRED, 410);
    return { inv, org };
  }

  // ---- links: an object URN to the app that opens it (resolve.ts, ADR 0015)

  app.get("/l/:urn", async (c) => {
    const found = await resolveUrn((await auth.$context).adapter, c.req.param("urn"));
    if (!found.ok) return linkNotFoundPage();
    return new Response(null, { status: 302, headers: { location: found.resolved.url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  });

  // Public and read-only: what any app or agent could learn from the manifests, nothing about a record.
  app.get("/v1/resolve", async (c) => {
    const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };
    const found = await resolveUrn((await auth.$context).adapter, c.req.query("urn") ?? "");
    if (!found.ok) return c.json({ error: found.status === 400 ? "invalid_request" : "not_found", error_description: found.error }, found.status, headers);
    return c.json(found.resolved, 200, headers);
  });

  // ---- workspace setup as JSON, for the Admetos app's Worker (setup.ts, ADR 0051)

  async function setupAs(c: Context) {
    const bearer = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const db = (await auth.$context).adapter;
    const jwks = createLocalJWKSet((await auth.api.getJwks()) as unknown as JSONWebKeySet);
    return { db, caller: await setupCaller(db, bearer, jwks, issuer, c.req.param("org") ?? "") };
  }

  function setupRefusal(c: Context, err: unknown) {
    if (!(err instanceof SetupRefused)) throw err;
    const headers: Record<string, string> = { "cache-control": "no-store" };
    if (err.status === 401) headers["www-authenticate"] = 'Bearer error="invalid_token"';
    return c.json({ error: err.code, error_description: err.message }, err.status, headers);
  }

  // The signed-in app shows only destinations that Accounts can open.
  // This is navigation state. Each operation still checks the live role.
  const accountServices = {
    approvals:!!options.autonomy, messaging:!!options.messaging,
    connections:!!options.connections, cards:!!options.cards, wallet:!!options.wallet,
  };
  app.get("/v1/orgs/:org/setup", async (c) => {
    try {
      const { db, caller } = await setupAs(c);
      const [state, available] = await Promise.all([
        readSetup({db,security:auth.security,mcpOrigin}, caller.org),
        caller.role==="member" ? new Set<string>() : availableProducts(db,catalog.map(p=>p.id)),
      ]);
      const directory = catalog.filter(p=>available.has(p.id) || state.products.includes(p.id))
        .map(({id,name,tagline})=>({id,name,tagline}));
      return c.json({...state,directory,services:accountServices}, 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // Read only the selected workspace. Account-wide sign-ins, IPs, details
  // and targets stay in Accounts. A general org:read client cannot read this.
  app.get("/v1/orgs/:org/audit", async (c) => {
    try {
      const { caller } = await setupAs(c);
      const app = caller.webClientId ? await appForClient(auth, caller.webClientId) : undefined;
      if (!isManager(caller.role) || !app?.metadata.firstParty || app.metadata.appId !== WEB_APP)
        throw new SetupRefused(403, "forbidden", "audit history requires a manager in the Admetos app");
      const cursor = c.req.query("before");
      if (cursor !== undefined && (!/^[1-9][0-9]{0,15}$/.test(cursor) || !Number.isSafeInteger(Number(cursor))))
        throw new SetupRefused(400, "invalid_request", "invalid cursor");
      const page = await audit.forWorkspace(caller.org.id, { limit: 50, ...(cursor ? { before: Number(cursor) } : {}) });
      const result = WorkspaceAudit.parse({
        items: page.entries.map(e => ({
          seq: e.seq, at: new Date(e.at).toISOString(), action: e.action,
          actor: { kind: e.actorType, name: e.actorType === "user" && e.actorId === caller.userId ? "You" : null },
          target: null, ok: e.outcome === "success", traceId: null,
        })),
        next: page.next ? String(page.next) : null,
      });
      return c.json(result, 200, { "cache-control": "private, no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // The members page's people and teams as JSON, as this member may see them (members.ts `workspaceMembers`).
  app.get("/v1/orgs/:org/members", async (c) => {
    try {
      const { db, caller } = await setupAs(c);
      const org = { id: caller.org.id, personal: isPersonal(caller.org.metadata) };
      const directory = await workspaceMembers(db, auth.security.db, org, caller.role);
      // Only the first-party account UI can request the same agent names shown on
      // its dashboard. A delegated token or a connected product gets members only.
      if (c.req.query("include") === "agents" && caller.webClientId) {
        const app = await appForClient(auth, caller.webClientId);
        if (app?.metadata.firstParty && app.metadata.appId === WEB_APP) {
          directory.agents = (await listOrgAgents(db, org.id))
            .filter(agent => !agent.revoked)
            .map(({ agentId, name }) => ({ id: agentId, name }));
        }
      }
      return c.json(directory, 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // A picker asks twice, on opening and when the person confirms the file.
  app.get("/v1/orgs/:org/files/recipient", async (c) => {
    try {
      const { db, caller } = await setupAs(c);
      const target = await fileRecipient(db, caller.org.id, c.req.query("app") ?? "", c.req.query("origin") ?? "", c.req.query("mode") ?? "");
      if (!target) return c.json({ error: "not_found" }, 404, { "cache-control": "no-store" });
      return c.json(target, 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // The apps installed in this workspace that open a Drive file of this type, and where (ADR 0053 decision 25).
  app.get("/v1/orgs/:org/openers", async (c) => {
    try {
      const { db, caller } = await setupAs(c);
      const products = await listInstallations(db, caller.org.id);
      const installed = new Set(products.map(i=>i.appId));
      const canRun=new Set(products.filter(i=>i.scopes.includes("drive:app")).map(i=>i.appId));
      const found = await openersFor(db, c.req.query("urn") ?? "", c.req.query("type") ?? "", installed,canRun,isManager(caller.role));
      if (!found) return c.json({ error: "invalid_request", error_description: "pass a Drive file urn and its media type" }, 400, { "cache-control": "no-store" });
      return c.json({ openers: found }, 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // One member's role, for the agent layer's machine token (member-role.ts, ADR 0076 decision 14). Audited per read.
  app.get("/v1/orgs/:org/members/:user/role", async (c) => {
    try {
      const bearer = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
      const db = (await auth.$context).adapter;
      const jwks = createLocalJWKSet((await auth.api.getJwks()) as unknown as JSONWebKeySet);
      const caller = await memberRoleCaller(db, bearer, jwks, issuer, c.req.param("org"), (clientId) => appForClient(auth, clientId));
      return c.json(await readMemberRole(db, auth.security, caller, c.req.param("user")), 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  app.post("/v1/orgs/:org/setup", async (c) => {
    try {
      const { db, caller } = await setupAs(c);
      const key = SetupIntentKey.safeParse(c.req.header("idempotency-key") ?? "");
      if (!key.success) throw new SetupRefused(400, "invalid_request", "send an Idempotency-Key");
      const body: unknown = await c.req.json().catch(() => undefined);
      const out = await saveSetup({ db, security: auth.security, mailer: options.mailer, issuer, mcpOrigin }, caller, body, key.data);
      publishSoon(c);
      return c.json({...out,state:{...out.state,services:accountServices}}, 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // An agent's colour, the one record of it (agents.ts `setAgentColor`): an owner or admin, through the app's Worker.
  app.put("/v1/orgs/:org/agents/:agent/color", async (c) => {
    try {
      const { db, caller } = await setupAs(c);
      if (!isManager(caller.role)) throw new SetupRefused(403, "forbidden", "only owners and admins change an agent's colour");
      const body = AgentColorInput.safeParse(await c.req.json().catch(() => undefined));
      if (!body.success) throw new SetupRefused(400, "invalid_request", "color is a palette name, or null");
      const out = await setAgentColor(db, auth.security, caller.org, { agentId: c.req.param("agent"), color: body.data.color, by: caller.userId }).catch((err) => {
        if (err instanceof AgentColorRefused) throw new SetupRefused(err.status, err.code, err.status === 404 ? "no such agent in this workspace" : "that agent is revoked");
        throw err;
      });
      publishSoon(c);
      return c.json(out, 200, { "cache-control": "no-store" });
    } catch (err) {
      return setupRefusal(c, err);
    }
  });

  // ---- a person's connections as JSON, for the Admetos app's Worker (connections.ts, ADR 0035, 0051, 0069)
  //
  // The same calls the Connections page makes, as the person the accounts token names (an agent or an
  // app is refused by `setupCaller`), with Accounts' own manage token: the service decides what they may
  // see and change, exactly as it does for the page. The person comes from the token, never the request.

  const CONNECTIONS_JSON_MAX_BYTES = 256 * 1024;

  /** The person behind the token, as the page's viewer, or the refusal. */
  async function connectionsCaller(c: Context): Promise<ConnectionsViewer> {
    if (!options.connections) throw new SetupRefused(404, "not_found", "connections are not configured here");
    const { db, caller } = await setupAs(c);
    return { db, user: { id: caller.userId }, org: { id: caller.org.id, slug: caller.org.slug, name: caller.org.name }, role: caller.role };
  }

  /**
   * A refusal as JSON. The service's own code and words go through scrubbed; anything it did not
   * answer cleanly (down, too long, unreadable, or refusing Accounts' own token) is `unavailable`.
   */
  function connectionsRefusal(c: Context, err: unknown) {
    if (err instanceof SetupRefused) return setupRefusal(c, err);
    const headers = { "cache-control": "no-store" };
    if (err instanceof ConnectionsRefused && [400, 403, 404, 409].includes(err.status)) {
      const code = /^[a-z_]{1,64}$/.test(err.code) ? err.code : "failed";
      return c.json({ error: code, ...(err.description ? { error_description: scrubText(err.description.slice(0, 500)).value } : {}) }, err.status as 400 | 403 | 404 | 409, headers);
    }
    log.warn("connections unavailable", { error: err instanceof ConnectionsRefused ? `${err.status} ${err.code}` : err instanceof Error ? err.name : "failed" });
    return c.json({ error: "unavailable" }, 503, headers);
  }

  const connectionIdParam = (c: Context) => {
    const id = c.req.param("id") ?? "";
    if (!/^con_[0-9a-z]{26}$/.test(id)) throw new ConnectionsRefused(404, "not_found");
    return id;
  };

  app.get("/v1/orgs/:org/connections", async (c) => {
    try {
      const v = await connectionsCaller(c);
      const read = await connectionRows(v);
      if (!read) throw new ConnectionsRefused(503, "unavailable");
      const body = PersonConnections.parse({
        connections: read.rows.map((r) => ({
          id: r.id,
          toolkit: r.toolkit,
          name: r.name,
          ...(r.account ? { account: r.account } : {}),
          owner: r.ownerKind,
          ownerName: r.owner,
          direct: r.direct,
          status: r.status,
          createdAt: r.createdAt,
          manageable: r.manageable,
          grants: r.grants.flatMap((g) => {
            const grantee = parseGranteeKey(g.key);
            return grantee ? [{ grantee, name: g.label }] : [];
          }),
        })),
      });
      return c.json(body, 200, { "cache-control": "no-store" });
    } catch (err) {
      return connectionsRefusal(c, err);
    }
  });

  app.delete("/v1/orgs/:org/connections/:id", async (c) => {
    try {
      const v = await connectionsCaller(c);
      await (await connectionsFor(v)).disconnect(connectionIdParam(c));
      return c.body(null, 204, { "cache-control": "no-store" });
    } catch (err) {
      return connectionsRefusal(c, err);
    }
  });

  // Only the signed-in person in the Admetos shell. The connection
  // service also checks link ownership before and after the day read.
  app.post("/v1/orgs/:org/connections/:id/files/meetings", async (c) => {
    try {
      const v = await connectionsCaller(c);
      const id = connectionIdParam(c);
      const text = await readCapped(c.req.raw, 2048);
      let day;
      try {
        day = FileMeetingDay.parse(JSON.parse(text ?? ""));
      } catch {
        throw new ConnectionsRefused(400, "invalid_request");
      }
      const response = await (await connectionsFor(v)).filesMeetings(id, day);
      // A removal during the upstream request must not return the guest list.
      await connectionsCaller(c);
      return c.json(response, 200, { "cache-control": "no-store" });
    } catch (err) {
      return connectionsRefusal(c, err);
    }
  });

  app.get("/v1/orgs/:org/connections/:id/slack/channels", async (c) => {
    try {
      const v = await connectionsCaller(c);
      const cursor = c.req.query("cursor");
      if (cursor !== undefined && cursor.length > 512) throw new ConnectionsRefused(400, "invalid_request");
      return c.json(await (await connectionsFor(v)).slackChannels(connectionIdParam(c), cursor), 200, { "cache-control": "no-store" });
    } catch (err) {
      return connectionsRefusal(c, err);
    }
  });

  app.put("/v1/orgs/:org/connections/:id/slack/channels", async (c) => {
    try {
      const v = await connectionsCaller(c);
      const id = connectionIdParam(c);
      const text = await readCapped(c.req.raw, CONNECTIONS_JSON_MAX_BYTES);
      if (text === undefined) throw new ConnectionsRefused(400, "invalid_request");
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new ConnectionsRefused(400, "invalid_request");
      }
      const input = SlackChoiceInput.safeParse(raw);
      if (!input.success) throw new ConnectionsRefused(400, "invalid_request");
      // The revision goes through as the person sent it: the service refuses an older one as a conflict.
      return c.json(await (await connectionsFor(v)).chooseSlackChannels(id, input.data), 200, { "cache-control": "no-store" });
    } catch (err) {
      return connectionsRefusal(c, err);
    }
  });

  // Better Auth answers only what it is allowed to (servedByBetterAuth); every other path is not found.
  app.all("*", async (c) => (servedByBetterAuth(c.req.path) ? auth.handler(c.req.raw) : notFound(c)));

  return app;
}

/**
 * Every value a `Cookie` header gives for `name`, with names trimmed and
 * values unquoted and decoded as Better Auth reads them. More than one means
 * the browser was sent a second copy: callers refuse rather than pick one.
 */
export function cookieValues(header: string | undefined, name: string): string[] {
  const out: string[] = [];
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      out.push(decodeURIComponent(value));
    } catch {
      out.push(value);
    }
  }
  return out;
}

/** The value of a cookie signed as Better Auth signs them (`value.base64(HMAC-SHA256)`), or undefined if the signature is not ours. */
export async function verifiedCookieValue(signed: string, secret: string): Promise<string | undefined> {
  const dot = signed.lastIndexOf(".");
  if (dot < 1) return undefined;
  const value = signed.slice(0, dot);
  const signature = signed.slice(dot + 1);
  return constantTimeEqual(signature, await makeSignature(value, secret)) ? value : undefined;
}

/** A person's role, checked positively: never an app's or an agent's. */
function isMemberRole(role: string): role is MemberRole {
  return (MemberRole.options as readonly string[]).includes(role);
}

/** The client id of an HTTP Basic client authentication header. */
function basicClientId(header: string | null): string | undefined {
  if (!header?.toLowerCase().startsWith("basic ")) return undefined;
  try {
    const decoded = atob(header.slice(6).trim());
    const id = decoded.slice(0, decoded.indexOf(":"));
    return id ? decodeURIComponent(id) : undefined;
  } catch {
    return undefined;
  }
}
