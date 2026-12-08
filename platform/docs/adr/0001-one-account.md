# 0001 One account across independent brands

Status: accepted (2026-12-07)

## Context
Fourteen-plus products ship under their own brands. None has users yet, so there is no migration cost to choosing one identity now.

## Decision
- Admetos Accounts (`accounts.admetos.org`) is the only hosted login. Every product offers "Sign in with Admetos" and nothing else.
- Products are standard OIDC relying parties: authorization code + PKCE (S256), exact redirect match, JWKS verification offline. No product imports Admetos-specific auth code to sign in; the SDK only removes boilerplate.
- A self-hosted or spun-out product points its OIDC client at a different issuer. Nothing else changes.
- Brands stay independent: own domain, own UI, own data store. The account is shared; the product is not.
- Cross-domain continuity uses `prompt=none` silent authorization (the Google pattern) and OIDC back-channel logout, so signing out of one product signs out of all.

## Consequences
- Accounts is a single point of failure for sign-in; it runs on Workers across regions and products keep their own sessions after sign-in.
- The IdP is Better Auth with its OAuth provider and organization plugins on D1. If the plugin cannot meet the spec in `specs/tokens.md`, the fallback is a dedicated IdP (Zitadel) behind the same issuer URL.
