import { z } from "zod";
import { ActivityItem, EVENTS_AUDIENCE, appFromSource, orgEventsChannel, type OrgClaim } from "@admetos/contracts";
import type { RealtimeBrowserFeed } from "@admetos/sdk/realtime";

/**
 * The console's activity view (`/orgs/<slug>/activity`, specs/console.md).
 *
 * Accounts reads the bus as itself: a short-lived access token it signs for
 * the bus audience, `app` = `CONSOLE_APP`, `org.role` = `app` (a machine,
 * never a person's role), and only `CONSOLE_BUS_SCOPES`. So the console can
 * list summaries (`GET /v1/activity`) and get a realtime token, and can
 * neither read payloads, publish, nor subscribe webhooks. The token never
 * leaves the server; the page receives only the realtime subscribe URL.
 */
export const CONSOLE_APP = "accounts";
export const CONSOLE_BUS_SCOPES = ["events:read", "realtime:subscribe"] as const;
export const CONSOLE_BUS_TOKEN_TTL_SECONDS = 60;
/** How many events the page shows. */
export const ACTIVITY_LIMIT = 50;
/** How often the page refetches when realtime is off or has failed. */
export const ACTIVITY_POLL_MS = 15_000;

const BUS_TIMEOUT_MS = 5000;

export interface ActivityOptions {
  /** The event bus's origin, e.g. https://events.admetos.org. */
  eventsUrl: string;
  /** How the browser listens. Absent: the page polls. */
  feed?: RealtimeBrowserFeed;
  fetch?: typeof fetch;
}

/** Claims of the console's bus token, signed by Accounts (auth.ts `consoleBusToken`). */
export function consoleBusClaims(issuer: string, org: Pick<OrgClaim, "id" | "slug" | "name">, jti: string) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: issuer,
    aud: EVENTS_AUDIENCE,
    sub: CONSOLE_APP,
    client_id: CONSOLE_APP,
    app: CONSOLE_APP,
    scope: CONSOLE_BUS_SCOPES.join(" "),
    org: { id: org.id, slug: org.slug, name: org.name, role: "app" },
    iat,
    exp: iat + CONSOLE_BUS_TOKEN_TTL_SECONDS,
    jti,
  };
}

const ActivityResponse = z.object({ activity: z.array(z.unknown()) });
const RealtimeTokenResponse = z.object({ token: z.string().min(1) });

/**
 * The org's newest events, as summaries. Anything the bus sends beyond the
 * summary fields is dropped here too. Undefined when the bus cannot be read.
 */
export async function readActivity(opts: ActivityOptions, token: string): Promise<ActivityItem[] | undefined> {
  try {
    const res = await (opts.fetch ?? fetch)(new URL(`/v1/activity?limit=${ACTIVITY_LIMIT}`, opts.eventsUrl), {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(BUS_TIMEOUT_MS),
      redirect: "error",
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = ActivityResponse.parse(await res.json());
    const out: ActivityItem[] = [];
    for (const raw of body.activity) {
      const item = ActivityItem.safeParse(raw);
      if (item.success) out.push(item.data);
    }
    return out.slice(0, ACTIVITY_LIMIT);
  } catch (err) {
    console.error("accounts: activity read failed", err instanceof Error ? err.message : err);
    return undefined;
  }
}

/**
 * The browser's subscribe URL for the org's events channel: a subscribe-only
 * realtime token from the bus, made into a URL by the feed adapter. Undefined
 * when realtime is not configured or the bus refuses; the page then polls.
 */
export async function liveUrl(opts: ActivityOptions, token: string, orgId: string): Promise<string | undefined> {
  if (!opts.feed) return undefined;
  const channel = orgEventsChannel(orgId);
  try {
    const res = await (opts.fetch ?? fetch)(new URL("/v1/realtime/token", opts.eventsUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ channels: [channel] }),
      signal: AbortSignal.timeout(BUS_TIMEOUT_MS),
      redirect: "error",
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    return opts.feed.url(RealtimeTokenResponse.parse(await res.json()).token, [channel]);
  } catch (err) {
    console.error("accounts: realtime token failed", err instanceof Error ? err.message : err);
    return undefined;
  }
}

/** The publishing app's id, from the event's source. */
export function sourceApp(source: string): string {
  try {
    return appFromSource(source);
  } catch {
    return source;
  }
}

/**
 * The page's script, served from this origin so the page's CSP can stay
 * `script-src 'self'`. It knows nothing about the realtime vendor: it opens the
 * URL in `data-live` with EventSource and treats every message as a nudge to
 * refetch the list from Accounts (`data-feed`), which checks membership again.
 * Without `data-live`, or once the stream closes, it polls. New rows are
 * prepended without animation.
 */
export const ACTIVITY_SCRIPT = `(() => {
  const list = document.getElementById("activity");
  const empty = document.getElementById("activity-empty");
  const failed = document.getElementById("activity-error");
  if (!list || !list.dataset.feed) return;
  const feed = list.dataset.feed;
  const max = Number(list.dataset.max) || ${ACTIVITY_LIMIT};
  const pollMs = Number(list.dataset.poll) || ${ACTIVITY_POLL_MS};
  let busy = false, again = false, nudge = 0, poller = 0, stopped = false, source = null;

  function stop() {
    stopped = true;
    clearInterval(poller);
    clearTimeout(nudge);
    if (source) source.close();
  }

  function merge(html) {
    const t = document.createElement("template");
    t.innerHTML = html;
    const rows = Array.from(t.content.children).filter((li) => li.dataset.id);
    const have = new Set(Array.from(list.children, (li) => li.dataset.id));
    const fresh = rows.filter((li) => !have.has(li.dataset.id));
    const leading = rows.slice(0, fresh.length).every((li) => !have.has(li.dataset.id));
    if (leading) list.prepend(...fresh);
    else list.replaceChildren(...rows);
    while (list.children.length > max) list.lastElementChild.remove();
    if (empty) empty.hidden = list.children.length > 0;
    if (failed) failed.hidden = true;
  }

  async function refresh() {
    if (stopped) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const res = await fetch(feed, { credentials: "same-origin", redirect: "error", headers: { accept: "text/html" } });
      if (res.status === 401 || res.status === 403) stop();
      else if (res.ok) merge(await res.text());
    } catch (_) {
      // Signed out (a redirect) or offline: keep what is shown; the next nudge or poll tries again.
    } finally {
      busy = false;
      if (again) { again = false; refresh(); }
    }
  }

  function poll() {
    if (stopped || poller) return;
    poller = setInterval(refresh, pollMs);
  }

  const live = list.dataset.live;
  if (live && "EventSource" in window) {
    source = new EventSource(live);
    source.onopen = refresh;
    source.onmessage = () => {
      clearTimeout(nudge);
      nudge = setTimeout(refresh, 250);
    };
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) { poll(); refresh(); }
    };
  } else {
    poll();
  }
})();
`;
