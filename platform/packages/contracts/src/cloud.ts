/**
 * Admetos Cloud (ADR 0052): the shared Cloudflare account's conventions as
 * data, so a test can hold every Worker to them. Products keep their own
 * stacks (ADR 0005); what runs here is platform services and the shared
 * services products adopt behind provider-neutral ports.
 */

/** Every Worker exists once per environment. Production carries the bare name. */
export const CLOUD_ENVIRONMENTS = ["dev", "preview", "production"] as const;
export type CloudEnvironment = (typeof CLOUD_ENVIRONMENTS)[number];

const SERVICE = /^[a-z][a-z0-9-]{1,30}$/;

/**
 * The name of a service's Worker, database, bucket or queue in an
 * environment: `admetos-<service>` in production, `admetos-<service>-<env>`
 * otherwise. One name per environment is what keeps a preview from ever
 * binding a production database.
 */
export function cloudResourceName(service: string, env: CloudEnvironment = "production"): string {
  if (!SERVICE.test(service)) throw new Error(`not a service name: ${service}`);
  return env === "production" ? `admetos-${service}` : `admetos-${service}-${env}`;
}

/** Where one workspace's objects live in a shared bucket: every key starts with this, and nothing else does. */
export function tenantPrefix(orgId: string): string {
  if (!/^org_[A-Za-z0-9]{4,40}$/.test(orgId)) throw new Error("not a workspace id");
  return `o/${orgId}/`;
}

export function keyBelongsTo(key: string, orgId: string): boolean {
  return key.startsWith(tenantPrefix(orgId)) && !key.includes("..") && !key.includes("//");
}

/**
 * Cloudflare's limits the platform designs against, as published in
 * Cloudflare's documentation on the date below (Workers Paid plan unless
 * named). Change one only after reading the page again; ADR 0052 lists the
 * sources.
 */
export const CLOUDFLARE_LIMITS = {
  verifiedOn: "2026-12-08",
  workers: { cpuMsMax: 300_000, cpuMsDefault: 30_000, memoryBytes: 128 * 1024 ** 2, subrequests: 10_000, scriptBytes: 64 * 1024 ** 2, envVars: 128, envVarBytes: 5 * 1024, workersPerAccount: 500, cronTriggers: 1_000, openConnections: 6 },
  /** The request body a zone accepts: 100 MB on Free and Pro, 200 MB on Business, up to 5 GB on Enterprise. */
  requestBodyBytes: { free: 100_000_000, pro: 100_000_000, business: 200_000_000 },
  r2: { objectBytes: 5 * 1024 ** 4, singleUploadBytes: 5 * 1024 ** 3, partMinBytes: 5 * 1024 ** 2, partMaxBytes: 5 * 1024 ** 3, parts: 10_000, keyBytes: 1_024, metadataBytes: 8_192, writesPerKeyPerSecond: 1, incompleteMultipartDays: 7, bucketsIncluded: 100_000 },
  d1: { databaseBytes: 10 * 1024 ** 3, databasesIncluded: 100_000, databasesMax: 1_000_000, accountBytes: 1024 ** 4, queriesPerInvocation: 1_000, rowBytes: 2 * 1024 ** 2, statementBytes: 100 * 1024, boundParameters: 100, queryMs: 30_000, timeTravelDays: 30 },
  queues: { messageBytes: 128 * 1024, batch: 100, messagesPerSecond: 5_000, retentionDays: 14, backlogBytes: 25 * 1024 ** 3, consumers: 250 },
  kv: { writesPerKeyPerSecond: 1, keyBytes: 512 },
  durableObjects: { storageBytesPerObject: 10 * 1024 ** 3, classes: 500 },
  vectorize: { dimensions: 1_536, namespacesPerIndex: 50_000, vectorsPerIndex: 20_000_000, topKWithMetadata: 50 },
  workflows: { stepResultBytes: 1024 ** 2, steps: 10_000, concurrentInstances: 50_000 },
} as const;

/**
 * Cloudflare's list prices on the same date, in micro-dollars, past what the
 * Workers Paid plan includes. What a service charges a workspace is its own
 * decision (ADR 0033); these say what the platform pays.
 */
export const CLOUDFLARE_PRICES_MICROS = {
  verifiedOn: "2026-12-08",
  workersPlanPerMonth: 5_000_000,
  workersPerMillionRequests: 300_000,
  workersPerMillionCpuMs: 20_000,
  r2StandardPerGbMonth: 15_000,
  r2ClassAPerMillion: 4_500_000,
  r2ClassBPerMillion: 360_000,
  r2EgressPerGb: 0,
  d1PerMillionRowsRead: 1_000,
  d1PerMillionRowsWritten: 1_000_000,
  d1PerGbMonth: 750_000,
  queuesPerMillionOperations: 400_000,
  kvPerMillionReads: 500_000,
  kvPerMillionWrites: 5_000_000,
  durableObjectsPerMillionRequests: 150_000,
  workersAiPerThousandNeurons: 11_000,
} as const;

/** A variable name that must be a secret (`wrangler secret put`), never a value in wrangler.toml. */
export function isSecretName(name: string): boolean {
  return /(SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|_KEY)$/.test(name) && !/^(PUBLIC|PUBLISHABLE)/.test(name);
}

/**
 * What is wrong with a Worker's wrangler.toml against ADR 0052: its name, a
 * secret written as a value, and per-environment names that are not the
 * environment's own; and a missing fetch_redirect_error flag, which the
 * platform's redirect-refusing outbound calls need to run at all. A line reader, not a TOML parser: it reads the shapes
 * this repository writes.
 */
export function wranglerProblems(toml: string): string[] {
  const problems: string[] = [];
  const name = /^name\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
  const service = name?.startsWith("admetos-") ? name.slice("admetos-".length) : undefined;
  if (!service || !SERVICE.test(service)) problems.push(`name "${name ?? ""}" is not admetos-<service>`);
  if (!/^compatibility_date\s*=/m.test(toml)) problems.push("no compatibility_date");
  // Outbound calls refuse redirects with fetch(..., { redirect: "error" }); without this flag the
  // Workers runtime throws on that option instead of refusing the redirect, so every such call fails.
  if (!/^compatibility_flags\s*=\s*\[[^\]]*"fetch_redirect_error"/m.test(toml)) problems.push("no fetch_redirect_error compatibility flag");
  let section = "";
  for (const raw of toml.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header) {
      section = header[1]!.trim();
      continue;
    }
    const vars = section === "vars" || /^env\.[a-z]+\.vars$/.test(section) ? [...line.matchAll(/^([A-Z][A-Z0-9_]*)\s*=\s*"([^"]*)"/g)] : [];
    const inline = /^vars\s*=\s*\{(.*)\}$/.exec(line)?.[1];
    if (inline) vars.push(...inline.matchAll(/([A-Z][A-Z0-9_]*)\s*=\s*"([^"]*)"/g));
    for (const m of vars) if (isSecretName(m[1]!) && m[2] !== "") problems.push(`${m[1]} is a secret written as a value`);
    const envName = /^env\.([a-z]+)$/.exec(section)?.[1];
    if (envName && header === null && !(CLOUD_ENVIRONMENTS as readonly string[]).includes(envName)) {
      if (!problems.includes(`env.${envName} is not one of ${CLOUD_ENVIRONMENTS.join(", ")}`)) problems.push(`env.${envName} is not one of ${CLOUD_ENVIRONMENTS.join(", ")}`);
    } else if (envName && service) {
      const want = cloudResourceName(service, envName as CloudEnvironment);
      const n = /^name\s*=\s*"([^"]+)"/.exec(line)?.[1];
      if (n !== undefined && n !== want) problems.push(`env.${envName} names the Worker "${n}", not "${want}"`);
      for (const m of line.matchAll(/(?:database_name|bucket_name|queue)\s*=\s*"([^"]+)"/g)) if (m[1] !== want) problems.push(`env.${envName} binds "${m[1]}", not its own "${want}"`);
    }
  }
  return problems;
}
