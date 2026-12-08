# 0021 Edge: traces begin at the front door, headers fill gaps

Status: accepted (2026-12-07)

## Context

The edge router (ADR 0008) is the first thing a request meets on every brand apex, then it proxies to the product or the static site. It started no trace, so a product's logs began mid-story with a trace id no client could see, and a request that failed at edge (unknown host, upstream down) left no trace at all.

Edge also set no security headers. That was deliberate: it fronts products that send their own Content-Security-Policy and Permissions-Policy, tuned to what their pages load and use (Podium needs the camera and microphone, Operate frames nothing, a docs site may embed demos). A proxy that applied the platform's set would replace a product's policy with one that loads nothing. But leaving everything to products means a static site or a product that forgot gets no `nosniff`, no HSTS and can be framed.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A trace begins at edge.** A valid incoming `traceparent` is continued, judged by the SDK's `parseTraceparent` (`startTrace`); a missing or malformed one starts a new trace, and the client's `tracestate` is then dropped. | A client that already traces (an agent, an SDK) keeps one trace end to end; a malformed header is never passed on, and one parser means it cannot be read two ways. |
| 2 | **Each upstream call is a child span** (`childTrace`), sent as `traceparent`; the site miss that falls back to the app is a second child in the same trace. | The product's `withTrace` continues edge's trace, so its log lines carry the same trace id. |
| 3 | **The response carries edge's own span as `traceparent`**, the convention `withTrace` already uses, replacing any value an upstream set. | Edge is the outermost span, so its value is the one a client should quote. No second header name (`traceresponse`) for clients to learn. |
| 4 | **One log line per request**: method, host, path (never the query string), upstream origin host or `edge`, status, duration and the trace. No headers, no bodies. A failed upstream call adds one error line. | Same shape as every platform Worker, so one query finds a request across edge and the product. |
| 5 | **On a product's response, edge never overwrites a header the product set, and never adds a CSP or a Permissions-Policy.** It fills only a missing `X-Content-Type-Options: nosniff`, `Strict-Transport-Security` (the platform value), `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY` when the product said nothing about framing (no `X-Frame-Options` and no CSP `frame-ancestors`). | These four cannot change what a page loads or which features it uses. The referrer policy is the browser default made explicit rather than the platform's `no-referrer`, which can break a product's same-origin Referer checks or a checkout that expects its origin. |
| 6 | **A response edge writes itself** (421 unknown host, 308 `www` redirect, 500 bad `ROUTES`, 502 upstream unreachable) **gets the full `withSecurityHeaders` set**, `DEFAULT_CSP` included. | Edge owns those bodies; they load nothing. |
| 7 | **A 101 is passed through untouched.** | A protocol switch has no page to protect and its headers cannot be rewritten without dropping the socket. |

## Consequences

- Edge now needs `nodejs_compat` for the SDK's `AsyncLocalStorage` and depends on `@admetos/sdk`.
- A product that must be framed says so: `frame-ancestors` in its CSP or its own `X-Frame-Options`. Until it does, edge denies framing.
- HSTS with `includeSubDomains` on a brand apex commits every subdomain of that brand to HTTPS for two years, unless the product sets its own HSTS.
- A client can send any valid `traceparent`, so trace ids are not proof of anything; they are for finding log lines, never for authorization.
- Edge has no health route of its own: every path on a brand host belongs to the site or the product.
