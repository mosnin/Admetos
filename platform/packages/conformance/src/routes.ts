/**
 * Deployment review over two private manifest files. A route can change even
 * when the set of authorities and the set of endpoints are unchanged. Retain
 * the ordered binding to each filter, record kind and media type. Compare
 * exact spellings without URL normalization or network access.
 */
import { argumentsHash, canonicalJson, type AppManifest } from "@admetos/contracts";
import { checkManifest, parseManifestDocument } from "@admetos/sdk/manifest";
import { preserved } from "./adoption.js";

type Route = { url: string; binding?: unknown };
const one = (url?: string): Route[] => url === undefined ? [] : [{ url }];
const many = (urls: readonly string[] = []): Route[] => urls.map(url => ({ url }));

function inventory(m: AppManifest) {
  return {
    homepage: one(m.homepage),
    "publisher.url": one(m.publisher.url),
    "auth.redirectUris": many(m.auth.redirectUris),
    "auth.postLogoutRedirectUris": many(m.auth.postLogoutRedirectUris),
    "auth.backchannelLogoutUri": one(m.auth.backchannelLogoutUri),
    "auth.native.redirectUris": many(m.auth.native?.redirectUris),
    "mcp.url": one(m.mcp?.url),
    "events.subscribes.endpoint": m.events.subscribes.map(({ filter, endpoint }) => ({ url: endpoint, binding: filter })),
    "events.publishes.schema": m.events.publishes.flatMap(({ type, schema }) =>
      schema === undefined ? [] : [{ url: schema, binding: type }]),
    "objects.url": m.objects.map(({ kind, is, url }) => ({ url, binding: [kind, is] })),
    "opens.url": m.opens.map(({ types, label, url }) => ({ url, binding: [label, types] })),
    "links.pattern": m.links.map(({ pattern }) => ({ url: pattern })),
    "onboarding.intentUrl": one(m.onboarding?.intentUrl),
  } satisfies Record<string, Route[]>;
}

type Field = keyof ReturnType<typeof inventory>;
export interface ManifestRouteReview {
  routeReviewVersion: 1;
  appId: string;
  /** Applies only to destinations and their route bindings, never to permissions. */
  status: "unchanged" | "changed";
  /** Hashes of the complete normalized manifests. Other changes can also change this pair. */
  baselineDigest: string;
  candidateDigest: string;
  changes: Array<{
    field: Field;
    /** Counts include duplicates. A replacement counts as one removal and one addition. */
    removed: number;
    added: number;
    reorderedOnly: boolean;
    /** Exact scheme and authority spelling, excluding opaque universal link patterns. */
    authoritiesChanged: boolean;
  }>;
}

function read(text: string): AppManifest {
  try {
    const raw = parseManifestDocument(text);
    const checked = checkManifest(raw);
    if (checked.ok && preserved(raw, checked.manifest)) return checked.manifest;
  } catch {
    // A parser can echo arbitrary input.
  }
  throw new TypeError("Expected a complete, valid manifest document");
}

function authorities(routes: readonly Route[]) {
  return canonicalJson([...new Set(routes.map(({ url }) => url.split(/[?#]/, 1)[0]!.split("/", 3).join("/")))].sort());
}

function delta(before: Route[], after: Route[]) {
  const counts = new Map<string, number>();
  for (const r of before) {
    const key = canonicalJson(r);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let removed = before.length, added = 0;
  for (const r of after) {
    const key = canonicalJson(r);
    const n = counts.get(key) ?? 0;
    if (n) {
      counts.set(key, n - 1);
      removed--;
    } else added++;
  }
  return { removed, added, reorderedOnly: !removed && !added };
}

/** Compare two v1 JSON documents for the same application. Keep the approved baseline independent. */
export async function reviewManifestRoutes(baseline: string, candidate: string): Promise<ManifestRouteReview> {
  const a = read(baseline), b = read(candidate);
  if (a.id !== b.id) throw new TypeError("Expected the same application");
  const old = inventory(a), next = inventory(b);
  const changes: ManifestRouteReview["changes"] = [];
  for (const field of Object.keys(old) as Field[]) {
    const before = old[field], after = next[field];
    if (canonicalJson(before) === canonicalJson(after)) continue;
    const authoritiesChanged = field !== "links.pattern" && authorities(before) !== authorities(after);
    changes.push({ field, ...delta(before, after), authoritiesChanged });
  }
  return {
    routeReviewVersion: 1, appId: a.id, status: changes.length ? "changed" : "unchanged",
    baselineDigest: await argumentsHash(a), candidateDigest: await argumentsHash(b), changes,
  };
}
