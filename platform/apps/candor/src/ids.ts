/**
 * Record ids and URNs (specs/candor.md, "Records"): `<prefix>_` plus 22
 * base62 characters from the platform's CSPRNG, and
 * `urn:admetos:candor:<noun>:<id>` (ADR 0030 decision 1).
 */
export const CANDOR_APP = "candor";
export const CANDOR_AUDIENCE = `urn:admetos:app:${CANDOR_APP}`;

export const ID_PREFIX = {
  trust_page: "tp",
  evidence: "ev",
  answer: "ans",
  review: "rev",
  access_request: "arq",
  disclosure: "dsc",
  grant: "grt",
  viewer: "vwr",
  review_item: "itm",
  changeset: "chg",
  rendition: "rnd",
} as const;

export type IdNoun = keyof typeof ID_PREFIX;
/**
 * The nouns the manifest declares; the rest are private rows. `review_item` is declared from M5 so each item's
 * approval is its own Inbox card; `changeset` (a proposed trust page change) so publishing it is one too.
 */
export const DECLARED_NOUNS = ["trust_page", "evidence", "answer", "review", "access_request", "disclosure", "review_item", "changeset"] as const;
export type DeclaredNoun = (typeof DECLARED_NOUNS)[number];

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** 22 base62 characters, about 131 bits, without modulo bias (rejection sampling). */
export function randomBase62(length = 22): string {
  let out = "";
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const b of bytes) {
      if (b < 248) out += ALPHABET[b % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

export function newId(noun: IdNoun): string {
  return `${ID_PREFIX[noun]}_${randomBase62()}`;
}

const ID_PATTERN = /^[a-z]{2,3}_[0-9A-Za-z]{22}$/;

export function isId(noun: IdNoun, id: string): boolean {
  return ID_PATTERN.test(id) && id.startsWith(`${ID_PREFIX[noun]}_`);
}

export function candorUrn(noun: DeclaredNoun, id: string): string {
  return `urn:admetos:${CANDOR_APP}:${noun}:${id}`;
}

/** ISO 8601 UTC text, the one time format in Candor's tables. */
export const iso = (ms: number): string => new Date(ms).toISOString();
