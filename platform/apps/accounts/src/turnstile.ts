/**
 * A check that the person signing in is a person (infra/cloudflare creates the
 * Turnstile widgets). Off unless both keys are set; then the first step of a
 * sign-in (the email that sends a code, which also signs a new address up, and
 * the password) carries a token that is verified here, server-side, before
 * anything is sent or checked.
 *
 * The pages know only `HumanCheck`: what goes in the head, what goes in the
 * form, which origins the policy lets in, and `verify`. Turnstile is one
 * implementation of it; tests use `fakeHumanCheck`.
 */

export interface HumanCheckWidget {
  /** Tags for the page head (the provider's script). */
  head: string;
  /** Markup inside the form; it adds the token field when the check passes. */
  body: string;
  /** Origins the page's content security policy must allow for scripts and frames. */
  origins: readonly string[];
}

export interface HumanCheck {
  widget: HumanCheckWidget;
  /** The form field that carries the token. */
  field: string;
  /** Whether the token is a fresh pass for this site. False for a missing token, a refusal or no answer. */
  verify(token: string | undefined, ip: string | undefined): Promise<boolean>;
}

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
export const TURNSTILE_VERIFY_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;
/** The field Turnstile's widget adds to the form it sits in. */
export const TURNSTILE_FIELD = "cf-turnstile-response";
/** Deadline for the verification call. */
export const TURNSTILE_TIMEOUT_MS = 5000;
/** Turnstile tokens are at most this long. */
const MAX_TOKEN = 2048;

export interface TurnstileConfig {
  siteKey: string;
  secretKey: string;
  /** The host the widget is served on; a pass from another host is refused. */
  hostname: string;
  /** Defaults to the global fetch. */
  fetch?: typeof fetch;
}

function attr(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

/** On only with both keys. One without the other leaves it off, so a half-set secret never locks everyone out. */
export function turnstileFromEnv(env: { TURNSTILE_SITE_KEY?: string; TURNSTILE_SECRET_KEY?: string }, issuer: string): Omit<TurnstileConfig, "fetch"> | undefined {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim();
  if (!siteKey || !secretKey) return undefined;
  return { siteKey, secretKey, hostname: new URL(issuer).hostname };
}

export function turnstile(config: TurnstileConfig): HumanCheck {
  const doFetch = config.fetch ?? fetch;
  return {
    field: TURNSTILE_FIELD,
    widget: {
      head: `<script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js" async defer></script>`,
      body: `<div class="cf-turnstile" data-sitekey="${attr(config.siteKey)}" data-appearance="interaction-only"></div>`,
      origins: [TURNSTILE_ORIGIN],
    },
    async verify(token, ip) {
      if (!token || token.length > MAX_TOKEN) return false;
      const body = new URLSearchParams({ secret: config.secretKey, response: token });
      if (ip && ip !== "unknown") body.set("remoteip", ip);
      try {
        const res = await doFetch(TURNSTILE_VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS) });
        if (!res.ok) return false;
        const json = (await res.json()) as { success?: unknown; hostname?: unknown };
        return json.success === true && json.hostname === config.hostname;
      } catch {
        // No answer is not a pass.
        return false;
      }
    },
  };
}

/** For tests: passes exactly `token`, and records what it was asked. */
export function fakeHumanCheck(token = "human"): HumanCheck & { asked: (string | undefined)[] } {
  const asked: (string | undefined)[] = [];
  return {
    asked,
    field: "human-check",
    widget: { head: `<script src="https://check.example/api.js" async defer></script>`, body: `<div class="human-check"></div>`, origins: ["https://check.example"] },
    async verify(t) {
      asked.push(t);
      return t === token;
    },
  };
}
