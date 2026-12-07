# 0005 Cloudflare first

Status: accepted (2026-12-07)

## Decision
Platform services run on Cloudflare: Workers for compute, D1 for relational state, Queues for fan-out and retries, R2 for large payloads (`dataref`), Durable Objects where one object must serialize writes (per-org sequencers, live sessions), KV only for cache. Product frontends move to Workers via OpenNext where they run Next.js; Vercel builds stay off for agent branches.

## Why
- One runtime and one bill for the shared layer; global by default; no cold-start tax on auth and event paths.
- Several products already target it (Everest, Callix, Glove), so the platform meets them where they are.

## Constraints
- Platform code uses WebCrypto and fetch, never Node-only APIs, so SDK code runs unchanged on Workers, Node, Deno and browsers.
- Products keep their existing databases (Convex, Postgres). Cloudflare-first applies to what Admetos runs, not a forced migration of product data.
- Vendor bindings live in composition roots; logic stays testable in Node offline.
