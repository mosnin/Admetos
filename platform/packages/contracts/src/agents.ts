/**
 * The agent layer (ADR 0027): always-on product specialists, one per product
 * per org, run by one first-party app. Three identities meet here, each from
 * a token type that already exists:
 *
 * - A1, A2: the agent layer asks Govern to provision a specialist and to
 *   vouch for it, with a service token like the gateway's at the policy
 *   decision point (ADR 0026): client credentials for its own first-party
 *   client, `SPECIALISTS_AUDIENCE`, `SPECIALISTS_SCOPE`, no org, 5 minutes.
 *   Govern then asks Accounts for the specialist's agent token with the
 *   ADR 0011 grant, unchanged.
 * - A3: a person calls the agent layer (the dock in a product's sidebar)
 *   with an ordinary person access token whose audience is
 *   `AGENTS_AUDIENCE`. Accounts links that audience only to the agent
 *   layer's first-party clients and issues it for at most 5 minutes.
 * - A4: a specialist summoned by a person reads a product as that person. The
 *   agent layer refreshes that person's dock session for the MCP gateway
 *   (`MCP_AUDIENCE`), narrowed to `AGENTS_GATEWAY_SCOPE`; the gateway's
 *   exchange then applies the person's own access at the product.
 */

/** The agent layer's manifest id. Reserved unless the manifest is first party. */
export const AGENT_LAYER_APP = "agents";

/** The audience of a person's token at the agent layer (A3). Never an app's, the bus's or the gateway's. */
export const AGENTS_AUDIENCE = "urn:admetos:agents";

/** The scopes a token at the agent layer may carry: the person's org, nothing else. */
export const AGENTS_SCOPES = ["org:read"] as const;

/** A person's token at the agent layer lives at most this long (seconds). */
export const AGENTS_TOKEN_TTL_SECONDS = 300;

/**
 * A4: the one scope the agent layer may carry at the MCP gateway (`MCP_AUDIENCE`)
 * for the person who summoned a specialist. It comes from that person's own
 * dock session, by the refresh grant alone, so a specialist reads a product as
 * that person and never wider: no write, no other person, no other org.
 */
export const AGENTS_GATEWAY_SCOPE = "context:read";

/**
 * The service token the agent layer presents at Govern to provision a
 * specialist (A1) and to ask for its agent token (A2). Not a manifest scope:
 * no app can declare it, and Accounts links the audience only to the first
 * party `agents` web client.
 */
export const SPECIALISTS_AUDIENCE = "urn:admetos:specialists";
export const SPECIALISTS_SCOPE = "specialists:manage";
/** The most a specialists service token may live (seconds). */
export const SPECIALISTS_TOKEN_MAX_TTL_SECONDS = 300;

/** A specialist's key within an org: the product's app id. Govern provisions one specialist per (org, key). */
export const SPECIALIST_KEY_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
