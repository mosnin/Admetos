import { AppManifest, MANIFEST_WELL_KNOWN_PATH, manifestProblems } from "@admetos/contracts";

export type ManifestResult = { ok: true; manifest: AppManifest } | { ok: false; problems: string[] };

export function checkManifest(input: unknown): ManifestResult {
  const parsed = AppManifest.safeParse(input);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  }
  const problems = manifestProblems(parsed.data);
  return problems.length ? { ok: false, problems } : { ok: true, manifest: parsed.data };
}

export async function fetchManifest(origin: string, doFetch: typeof fetch = fetch): Promise<ManifestResult> {
  const res = await doFetch(new URL(MANIFEST_WELL_KNOWN_PATH, origin), { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!res.ok) return { ok: false, problems: [`GET ${MANIFEST_WELL_KNOWN_PATH} returned ${res.status}`] };
  return checkManifest(await res.json());
}
