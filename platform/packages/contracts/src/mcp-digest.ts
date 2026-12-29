import { canonicalJson } from "./policy.js";

export async function mcpDigest(value: unknown) {
  return digestCanonical(canonicalJson(value));
}

/** @internal Caller supplies exactly the output of canonicalJson. */
export async function digestCanonical(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sha256:" + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}
