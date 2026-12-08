# 0004 One manifest, one store, open to outside developers

Status: accepted (2026-12-07). Installations, the admin grant this ADR calls for, are specified in ADR 0010.

- An app joins the ecosystem by shipping `admetos.app.json` (spec: `specs/app-manifest.md`), served at `/.well-known/admetos-app.json`.
- The manifest declares; Admetos grants. Redirect URIs, scopes, event types and subscriptions become authority only when an org admin installs the app.
- Scopes are a closed vocabulary. An app may publish events only in its own namespace (`com.admetos.<app>.*`).
- First-party products use the same manifest and pass the same conformance suite as third-party apps. There is no private side door.
- Listing in the store requires passing `@admetos/conformance` (offline: manifest validity, token refusal cases, webhook signature cases, back-channel logout).
