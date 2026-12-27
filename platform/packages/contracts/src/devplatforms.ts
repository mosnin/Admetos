import * as z from "zod";
import type { CatalogTool, CatalogToolkit, ProviderExecution } from "./connections.js";
import type { PolicyEnvironment, SensitiveArea, ToolCompensation } from "./policy.js";

/**
 * Developer platforms as first-party connectors (ADR 0045) and their
 * webhooks on the bus (ADR 0046). GitHub, Vercel and Cloudflare are connected
 * once in Accounts like any other toolkit, but the connections service talks
 * to each one directly instead of through Composio: a GitHub App with
 * installation tokens minted per call, a Vercel integration over OAuth, and
 * Cloudflare OAuth. They sit behind the same catalog, grants, receipts and
 * gateway policy as every other connection.
 */

/** The toolkits the service connects directly. Each one's slug is its connector's name. */
export const DIRECT_TOOLKITS = ["github", "vercel", "cloudflare"] as const;
export type DirectToolkit = (typeof DIRECT_TOOLKITS)[number];

export function isDirectToolkit(slug: string): slug is DirectToolkit {
  return (DIRECT_TOOLKITS as readonly string[]).includes(slug);
}

/**
 * The tools of a direct toolkit the provider adapter can also run, on a
 * connection made through it before the toolkit was direct (ADR 0045,
 * decision 11): the catalog's GitHub tools from before, under their provider
 * slugs. Every other tool of a direct toolkit runs only on a direct
 * connection, and a call prefers one whenever the caller has one.
 */
export const PROVIDER_RUNNABLE_TOOLS: Readonly<Record<DirectToolkit, readonly string[]>> = {
  github: ["github_list_repository_issues", "github_create_an_issue", "github_create_an_issue_comment"],
  vercel: [],
  cloudflare: [],
};

/** Whether a tool of a direct toolkit may run on a connection the provider adapter made. */
export function providerRunnable(toolkit: DirectToolkit, tool: string): boolean {
  return PROVIDER_RUNNABLE_TOOLS[toolkit].includes(tool);
}

/**
 * What an agent's call actually carries, per kind of connection, so the
 * connections page can say how much of the account's access is short-lived.
 * `per_call`: a token minted for each call and narrowed to it (a GitHub App
 * installation token, about an hour). `renewing`: an access token that expires
 * and is renewed from a sealed refresh token (Cloudflare OAuth). `long_lived`:
 * a token that lives until the installation is removed (a Vercel integration).
 * `provider`: the provider adapter holds the credential and Admetos never sees it.
 */
export const TOKEN_LIFETIMES = ["per_call", "renewing", "long_lived", "provider"] as const;
export type TokenLifetime = (typeof TOKEN_LIFETIMES)[number];
export const DIRECT_TOKEN_LIFETIME: Record<DirectToolkit, TokenLifetime> = { github: "per_call", cloudflare: "renewing", vercel: "long_lived" };

/** Short-lived: nothing an agent holds outlives the hour. */
export function isShortLived(t: TokenLifetime): boolean {
  return t === "per_call" || t === "renewing";
}

// ---- input schemas -----------------------------------------------------------------

type Schema = Record<string, unknown>;
const str = (description: string, extra: Schema = {}): Schema => ({ type: "string", description, ...extra });
const int = (description: string): Schema => ({ type: "integer", minimum: 1, description });
const obj = (properties: Record<string, Schema>, required: string[]): Schema => ({ type: "object", properties, required, additionalProperties: false });

const GH_OWNER = "^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$";
const GH_REPO = "^[A-Za-z0-9._-]{1,100}$";
const GH_BRANCH = "^(?!/)(?!.*\\.\\.)(?!.*//)[A-Za-z0-9._/-]{1,200}(?<!/)$";
const SHA = "^[0-9a-f]{40}$";
const owner = str("The account that owns the repository.", { pattern: GH_OWNER });
const repo = str("The repository's name.", { pattern: GH_REPO });
const branch = (d: string) => str(d, { pattern: GH_BRANCH });

/** The environments a deploy tool names, read by the gateway from its `environment` argument (ADR 0025). */
const ENV_ARGUMENT = str("Where it lands: production, staging, or development (a preview).", { enum: ["production", "staging", "development"] });

const VERCEL_ID = (prefix: string, d: string) => str(d, { pattern: `^${prefix}_[A-Za-z0-9]{1,64}$` });
const VERCEL_PROJECT = str("The project's id or name.", { pattern: "^[A-Za-z0-9._-]{1,100}$" });
const CF_ID = (d: string) => str(d, { pattern: "^[0-9a-f]{32}$" });

// ---- the catalog --------------------------------------------------------------------

interface Facts {
  environment?: PolicyEnvironment | { argument: string };
  areas?: SensitiveArea[];
  irreversible?: boolean;
}

const read = (name: string, description: string, inputSchema: Schema): CatalogTool => ({ name, description, effect: "read", output: "untrusted", inputSchema });
const write = (name: string, description: string, inputSchema: Schema, compensation: ToolCompensation = "manual", facts: Facts = {}): CatalogTool => ({
  name,
  description,
  effect: "write",
  output: "untrusted",
  compensation,
  inputSchema,
  ...facts,
});
const destructive = (name: string, description: string, inputSchema: Schema, facts: Facts = {}): CatalogTool => ({ name, description, effect: "destructive", output: "untrusted", compensation: "none", inputSchema, ...facts });

const github: CatalogToolkit = {
  slug: "github",
  name: "GitHub",
  kind: "connect",
  via: "direct",
  tools: [
    read("github_get_repository", "Read a repository.", obj({ owner, repo }, ["owner", "repo"])),
    read("github_list_repository_issues", "List a repository's issues.", obj({ owner, repo, state: str("open, closed or all.", { enum: ["open", "closed", "all"] }) }, ["owner", "repo"])),
    write("github_create_an_issue", "Open an issue.", obj({ owner, repo, title: str("The title.", { maxLength: 256 }), body: str("The body, in Markdown.", { maxLength: 65536 }) }, ["owner", "repo", "title"])),
    write("github_create_an_issue_comment", "Comment on an issue or pull request.", obj({ owner, repo, issue_number: int("The issue or pull request number."), body: str("The comment.", { maxLength: 65536 }) }, ["owner", "repo", "issue_number", "body"])),
    read("github_list_pull_requests", "List a repository's pull requests.", obj({ owner, repo, state: str("open, closed or all.", { enum: ["open", "closed", "all"] }) }, ["owner", "repo"])),
    {
      ...write(
        "github_create_branch",
        "Create a branch at a commit.",
        obj({ owner, repo, branch: branch("The new branch's name."), sha: str("The commit it starts at.", { pattern: SHA }) }, ["owner", "repo", "branch", "sha"]),
        { tool: "github_delete_branch", arguments: { owner: "/arguments/owner", repo: "/arguments/repo", branch: "/arguments/branch" } },
      ),
      // A branch someone has pushed to since is not deleted on an undo (ADR 0032 decision 5).
      observe: { tool: "github_get_branch", arguments: { owner: "/arguments/owner", repo: "/arguments/repo", branch: "/arguments/branch" }, fields: { "/result/data/commit/sha": "/arguments/sha" } },
    },
    read("github_get_branch", "Read a branch and the commit it points at.", obj({ owner, repo, branch: branch("The branch.") }, ["owner", "repo", "branch"])),
    destructive("github_delete_branch", "Delete a branch.", obj({ owner, repo, branch: branch("The branch to delete.") }, ["owner", "repo", "branch"])),
    {
      ...write(
        "github_create_pull_request",
        "Open a pull request.",
        obj(
          { owner, repo, title: str("The title.", { maxLength: 256 }), head: branch("The branch with the changes."), base: branch("The branch to merge into."), body: str("The description.", { maxLength: 65536 }), draft: { type: "boolean" } },
          ["owner", "repo", "title", "head", "base"],
        ),
        // The number exists only in GitHub's answer; the gateway reads it from the result (ADR 0032).
        { tool: "github_close_pull_request", arguments: { owner: "/arguments/owner", repo: "/arguments/repo", pull_number: "/result/data/number" } },
      ),
      // Read back before it is closed (ADR 0032 decision 5), compared in the fields the call wrote, where GitHub shows them.
      observe: {
        tool: "github_get_pull_request",
        arguments: { owner: "/arguments/owner", repo: "/arguments/repo", pull_number: "/result/data/number" },
        fields: {
          "/result/data/title": "/arguments/title",
          "/result/data/body": "/arguments/body",
          "/result/data/head/ref": "/arguments/head",
          "/result/data/base/ref": "/arguments/base",
          "/result/data/state": "/result/data/state",
        },
      },
    },
    read("github_get_pull_request", "Read a pull request.", obj({ owner, repo, pull_number: int("The pull request number.") }, ["owner", "repo", "pull_number"])),
    write("github_close_pull_request", "Close a pull request without merging it.", obj({ owner, repo, pull_number: int("The pull request number.") }, ["owner", "repo", "pull_number"])),
    destructive(
      "github_merge_pull_request",
      "Merge a pull request.",
      obj({ owner, repo, pull_number: int("The pull request number."), sha: str("Merge only if the head is still this commit.", { pattern: SHA }), merge_method: str("merge, squash or rebase.", { enum: ["merge", "squash", "rebase"] }) }, [
        "owner",
        "repo",
        "pull_number",
      ]),
    ),
    destructive("github_force_update_branch", "Move a branch to any commit, discarding commits that are no longer on it.", obj({ owner, repo, branch: branch("The branch to move."), sha: str("The commit to move it to.", { pattern: SHA }) }, ["owner", "repo", "branch", "sha"])),
    read("github_get_file", "Read a file.", obj({ owner, repo, path: str("The file's path.", { maxLength: 1024 }), ref: branch("A branch, tag or commit.") }, ["owner", "repo", "path"])),
    read("github_list_workflow_runs", "List a repository's workflow runs.", obj({ owner, repo, branch: branch("Only runs on this branch.") }, ["owner", "repo"])),
  ],
};

const vercel: CatalogToolkit = {
  slug: "vercel",
  name: "Vercel",
  kind: "connect",
  via: "direct",
  tools: [
    read("vercel_list_projects", "List projects.", obj({ search: str("Only projects whose name contains this.", { maxLength: 100 }) }, [])),
    read("vercel_list_deployments", "List deployments.", obj({ project_id: VERCEL_ID("prj", "Only this project's deployments."), environment: str("Only deployments to production or preview.", { enum: ["production", "preview"] }) }, [])),
    destructive(
      "vercel_create_deployment",
      "Redeploy an existing deployment to an environment.",
      obj({ project: VERCEL_PROJECT, deployment_id: VERCEL_ID("dpl", "The deployment whose source to build again."), environment: ENV_ARGUMENT }, ["project", "deployment_id", "environment"]),
      { environment: { argument: "environment" } },
    ),
    destructive("vercel_promote_deployment", "Point production traffic at a deployment.", obj({ project_id: VERCEL_ID("prj", "The project."), deployment_id: VERCEL_ID("dpl", "The deployment to promote.") }, ["project_id", "deployment_id"]), {
      environment: "production",
    }),
    destructive("vercel_rollback_deployment", "Point production traffic back at an earlier production deployment.", obj({ project_id: VERCEL_ID("prj", "The project."), deployment_id: VERCEL_ID("dpl", "The deployment to roll back to.") }, ["project_id", "deployment_id"]), {
      environment: "production",
    }),
    destructive("vercel_delete_project", "Delete a project and its deployments.", obj({ project: VERCEL_PROJECT }, ["project"]), { environment: "production" }),
    write(
      "vercel_create_env_var",
      "Add an encrypted environment variable to a project.",
      obj({ project: VERCEL_PROJECT, key: str("The variable's name.", { pattern: "^[A-Za-z_][A-Za-z0-9_]{0,255}$" }), value: str("The value. Never logged or kept by Admetos.", { maxLength: 65536 }), environment: ENV_ARGUMENT }, ["project", "key", "value", "environment"]),
      "manual",
      { environment: { argument: "environment" }, areas: ["secrets"] },
    ),
  ],
};

const cloudflare: CatalogToolkit = {
  slug: "cloudflare",
  name: "Cloudflare",
  kind: "connect",
  via: "direct",
  tools: [
    read("cloudflare_list_accounts", "List the accounts the connection reaches.", obj({}, [])),
    read("cloudflare_list_zones", "List zones.", obj({ account_id: CF_ID("Only this account's zones.") }, [])),
    read("cloudflare_list_dns_records", "List a zone's DNS records.", obj({ zone_id: CF_ID("The zone.") }, ["zone_id"])),
    read("cloudflare_get_dns_record", "Read one DNS record.", obj({ zone_id: CF_ID("The zone."), record_id: CF_ID("The record.") }, ["zone_id", "record_id"])),
    {
      ...write(
        "cloudflare_create_dns_record",
        "Create a DNS record.",
        obj(
          {
            zone_id: CF_ID("The zone."),
            type: str("The record type.", { enum: ["A", "AAAA", "CNAME", "TXT", "MX", "CAA", "SRV", "NS"] }),
            name: str("The record's name.", { maxLength: 255 }),
            content: str("The record's value.", { maxLength: 4096 }),
            ttl: { type: "integer", minimum: 1, maximum: 86400 },
            proxied: { type: "boolean" },
          },
          ["zone_id", "type", "name", "content"],
        ),
        { tool: "cloudflare_delete_dns_record", arguments: { zone_id: "/arguments/zone_id", record_id: "/result/data/id" } },
        { environment: "production" },
      ),
      // Deleting the record undoes it only while it still says what the call made it say (ADR 0032 decision 5).
      observe: {
        tool: "cloudflare_get_dns_record",
        arguments: { zone_id: "/arguments/zone_id", record_id: "/result/data/id" },
        fields: {
          "/result/data/type": "/arguments/type",
          "/result/data/name": "/result/data/name",
          "/result/data/content": "/result/data/content",
          "/result/data/ttl": "/result/data/ttl",
          "/result/data/proxied": "/result/data/proxied",
        },
      },
    },
    destructive("cloudflare_delete_dns_record", "Delete a DNS record.", obj({ zone_id: CF_ID("The zone."), record_id: CF_ID("The record.") }, ["zone_id", "record_id"]), { environment: "production" }),
    destructive("cloudflare_purge_cache", "Purge a zone's cache, all of it or the listed URLs.", obj({ zone_id: CF_ID("The zone."), files: { type: "array", items: str("A URL.", { maxLength: 2048 }), maxItems: 30 }, purge_everything: { type: "boolean" } }, ["zone_id"]), {
      environment: "production",
    }),
    read("cloudflare_list_workers", "List an account's Workers.", obj({ account_id: CF_ID("The account.") }, ["account_id"])),
  ],
};

/** The developer toolkits in the catalog, in the order Accounts lists them. */
export const DEVELOPER_TOOLKITS: readonly CatalogToolkit[] = [github, vercel, cloudflare];

// ---- the direct connector port --------------------------------------------------------

/** A credential the service holds for a connection: sealed at rest, never logged, never returned. */
export interface DirectCredential {
  token: string;
  refreshToken?: string;
  /** Milliseconds since the epoch. */
  expiresAt?: number;
}

/** What a linked connection is to its connector. */
export interface DirectLink {
  /** The provider's id for what was installed: a GitHub installation, a Vercel configuration, a Cloudflare connection. */
  externalId: string;
  /** Where its webhooks come from: the Vercel team or user, the Cloudflare account. */
  scope?: string;
  credential?: DirectCredential;
}

/** One step of a person coming back from the provider. */
export type LinkStepResult =
  /** Send the person here next (GitHub: authorize, to prove the installation is theirs). `candidate` is kept for the next step. */
  | { kind: "continue"; url: string; candidate: string }
  | { kind: "linked"; externalId: string; scope?: string; label: string; credential?: DirectCredential }
  | { kind: "refused"; reason: LinkRefusal };

export const LINK_REFUSALS = ["denied", "mismatch", "invalid_request", "provider_error", "provider_unavailable"] as const;
export type LinkRefusal = (typeof LINK_REFUSALS)[number];

export interface DirectExecuteInput {
  /** The gateway name, lowercase. */
  tool: string;
  arguments: Record<string, unknown>;
  link: DirectLink;
  /** Run a write only if the record still has this strong version tag (`If-Match`); a platform that refuses answers `precondition_failed` (ADR 0032). */
  ifMatch?: string;
}

/**
 * A first-party connector: the only code that knows one platform's API. The
 * service owns state, PKCE verifiers, sealing, grants, receipts and events;
 * the connector turns a step into one or two provider calls. Every call has a
 * deadline and goes out through a traced fetch. Provider text never leaves it.
 */
export interface DirectConnector {
  readonly toolkit: DirectToolkit;
  /** Where to send the person to install or authorize. `state` and the PKCE challenge travel with it where the platform takes them. */
  begin(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  /** Turn what the provider sent back into the next step. `candidate` is what an earlier `continue` asked to keep. */
  complete(
    input: { params: Record<string, string>; redirectUri: string; state: string; codeVerifier: string; codeChallenge: string; candidate?: string },
    signal?: AbortSignal,
  ): Promise<LinkStepResult>;
  /** Run one catalog tool. Never throws for a tool failure. `credential` is set when the connector renewed it. */
  execute(input: DirectExecuteInput, signal?: AbortSignal): Promise<ProviderExecution & { credential?: DirectCredential }>;
  /** Uninstall or revoke at the provider. Idempotent: already gone is not an error. */
  remove(link: DirectLink, signal?: AbortSignal): Promise<void>;
}

// ---- events (ADR 0046) ------------------------------------------------------------------

/**
 * Provider webhooks, normalized. Published only for connections the org owns
 * (a person's connection is theirs, and the bus has no per-person audience).
 * Payloads are ids, refs and hosts with bounded patterns: never a commit
 * message, an author, a title, a body, a log line or an alert's text.
 */
export const DEVELOPER_EVENT_TYPES = {
  githubPush: "com.admetos.connections.github.push",
  githubPullRequest: "com.admetos.connections.github_pull_request.changed",
  githubWorkflowRun: "com.admetos.connections.github_workflow_run.completed",
  vercelDeploymentCreated: "com.admetos.connections.vercel_deployment.created",
  vercelDeploymentReady: "com.admetos.connections.vercel_deployment.ready",
  vercelDeploymentError: "com.admetos.connections.vercel_deployment.error",
  vercelDeploymentCanceled: "com.admetos.connections.vercel_deployment.canceled",
  vercelDeploymentPromoted: "com.admetos.connections.vercel_deployment.promoted",
  cloudflareAlertFired: "com.admetos.connections.cloudflare_alert.fired",
  cloudflareAlertResolved: "com.admetos.connections.cloudflare_alert.resolved",
} as const;
export type DeveloperEventType = (typeof DEVELOPER_EVENT_TYPES)[keyof typeof DEVELOPER_EVENT_TYPES];

const ConnectionUrn = z.string().regex(/^urn:admetos:connections:connection:con_[0-9a-z]{26}$/);
const Repository = z.object({ id: z.string().regex(/^[0-9]{1,20}$/), fullName: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/) }).strict();
const GitRef = z.string().regex(/^[A-Za-z0-9._/-]{1,250}$/);
const Sha = z.string().regex(/^[0-9a-f]{40}$/);
const Host = z.string().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const VercelTarget = z.enum(["production", "staging", "preview"]);
const VercelDeployment = z
  .object({
    connection: ConnectionUrn,
    deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]{1,64}$/),
    projectId: z.string().regex(/^prj_[A-Za-z0-9]{1,64}$/),
    target: VercelTarget,
    host: Host.optional(),
    /** The provider's event id, for a consumer's own dedupe. */
    deliveryId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  })
  .strict();
const CloudflareAlert = z
  .object({
    connection: ConnectionUrn,
    accountId: z.string().regex(/^[0-9a-f]{32}$/),
    alertType: z.string().regex(/^[a-z][a-z0-9_]{0,99}$/),
    policyId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/).optional(),
    correlationId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/).optional(),
    deliveryId: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  })
  .strict();

export const DEVELOPER_EVENT_DATA = {
  [DEVELOPER_EVENT_TYPES.githubPush]: z
    .object({ connection: ConnectionUrn, repository: Repository, ref: GitRef, before: Sha, after: Sha, forced: z.boolean(), deleted: z.boolean(), deliveryId: z.string().regex(/^[0-9a-f-]{1,64}$/) })
    .strict(),
  [DEVELOPER_EVENT_TYPES.githubPullRequest]: z
    .object({
      connection: ConnectionUrn,
      repository: Repository,
      number: z.number().int().positive(),
      action: z.enum(["opened", "reopened", "synchronize", "closed", "merged", "ready_for_review"]),
      head: Sha,
      base: GitRef,
      deliveryId: z.string().regex(/^[0-9a-f-]{1,64}$/),
    })
    .strict(),
  [DEVELOPER_EVENT_TYPES.githubWorkflowRun]: z
    .object({
      connection: ConnectionUrn,
      repository: Repository,
      runId: z.string().regex(/^[0-9]{1,20}$/),
      headSha: Sha,
      conclusion: z.enum(["success", "failure", "cancelled", "timed_out", "skipped", "neutral", "action_required", "stale"]),
      deliveryId: z.string().regex(/^[0-9a-f-]{1,64}$/),
    })
    .strict(),
  [DEVELOPER_EVENT_TYPES.vercelDeploymentCreated]: VercelDeployment,
  [DEVELOPER_EVENT_TYPES.vercelDeploymentReady]: VercelDeployment,
  [DEVELOPER_EVENT_TYPES.vercelDeploymentError]: VercelDeployment,
  [DEVELOPER_EVENT_TYPES.vercelDeploymentCanceled]: VercelDeployment,
  [DEVELOPER_EVENT_TYPES.vercelDeploymentPromoted]: VercelDeployment,
  [DEVELOPER_EVENT_TYPES.cloudflareAlertFired]: CloudflareAlert,
  [DEVELOPER_EVENT_TYPES.cloudflareAlertResolved]: CloudflareAlert,
} as const satisfies Record<DeveloperEventType, z.ZodTypeAny>;

/** A Vercel deployment event's data, as a consumer reads it. */
export type VercelDeploymentEventData = z.infer<typeof VercelDeployment>;

/** The data of a developer event, or undefined when it is not one or does not hold to its schema. */
export function developerEventData(type: string, data: unknown): Record<string, unknown> | undefined {
  const schema = (DEVELOPER_EVENT_DATA as Record<string, z.ZodTypeAny>)[type];
  if (!schema) return undefined;
  const parsed = schema.safeParse(data);
  return parsed.success ? (parsed.data as Record<string, unknown>) : undefined;
}

/** The URN of a developer platform record, the `subject` of its events. Ids only. */
export function developerUrn(toolkit: DirectToolkit, kind: "repository" | "deployment" | "alert", id: string): string {
  return `urn:admetos:connections:${toolkit}_${kind}:${id}`;
}
