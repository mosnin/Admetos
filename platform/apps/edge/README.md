# Admetos edge router

One Worker in front of every brand host (ADR 0008). On an apex such as `operate.to`, app paths (`/dashboard`, `/api`, `/sign-in`, `/oauth`, `/.well-known`, ... see `DEFAULT_APP_PATHS`, overridable per host) go to the product; everything else goes to the static Astro site. A site miss on GET falls back to the app, so an unlisted app route still works. `www.` redirects to the apex. `docs.` and `help.` hosts map to their static builds. Unknown hosts get 421.

Forwarding headers from the client are replaced, and the origin receives `x-forwarded-host` with the public host. Apps behind it must build absolute URLs (OAuth redirect URIs, cookies) from `x-forwarded-host`. Origin redirects back to the origin's own hostname are rewritten to the public host.

Config is the `ROUTES` var, validated at first request:

```json
{"hosts":{"operate.to":{"site":"https://<site origin>","app":"https://<app origin>"},"docs.operate.to":{"site":"https://<docs origin>"}}}
```
