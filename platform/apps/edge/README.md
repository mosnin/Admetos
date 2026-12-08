# Admetos edge router

One Worker in front of every brand host (ADR 0008). On an apex such as `operate.to`, app paths (`/dashboard`, `/api`, `/sign-in`, `/oauth`, `/.well-known`, ... see `DEFAULT_APP_PATHS`, overridable per host) go to the product; everything else goes to the static Astro site. A site miss on GET falls back to the app, so an unlisted app route still works. `www.` redirects to the apex. `docs.` and `help.` hosts map to their static builds. Unknown hosts get 421.

Forwarding headers from the client are replaced, and the origin receives `x-forwarded-host` with the public host. Apps behind it must build absolute URLs (OAuth redirect URIs, cookies) from `x-forwarded-host`. Origin redirects back to the origin's own hostname are rewritten to the public host.

Tracing begins here (ADR 0021): a valid client `traceparent` is continued, otherwise a trace starts; each upstream call gets a child span, the response carries edge's span as `traceparent`, and one line is logged per request (method, host, path without the query string, upstream, status, duration, trace). On a product's response edge only fills missing `nosniff`, HSTS, `Referrer-Policy` and, when the product said nothing about framing, `X-Frame-Options: DENY`; it never overwrites a header or adds a CSP. Responses edge writes itself (421, 308, 500, 502) get the full `@admetos/sdk/headers` set.

Config is the `ROUTES` var, validated at first request:

```json
{"hosts":{"operate.to":{"site":"https://<site origin>","app":"https://<app origin>"},"docs.operate.to":{"site":"https://<docs origin>"}}}
```
