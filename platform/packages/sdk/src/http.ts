/**
 * The DOM fetch implementation honors credentials. A Worker has no browser
 * cookie jar and its RequestInit omits this optional field. Spread the
 * portable settings to keep both environments type-safe.
 */
export const PRIVATE_FETCH = { redirect: "manual", credentials: "omit", cache: "no-store" } as const;
