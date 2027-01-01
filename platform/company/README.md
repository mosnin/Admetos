# Admetos Agent Cloud

Agent Cloud is the signed-in workspace for hosted agents, run history, approvals, evaluations, connections and spending. Open the workspace picker to change scope. Personal sign-in activity stays with its owner. A decision authorizes an action. The run record shows what actually happened.

## Build for Accounts

Use Node 24. [Prepare the pinned Apollo build](../apollo/README.md) with its own package manager and export `APOLLO_DESIGN_DIR`. Run from `platform/company` after installing the platform workspace.

```sh
npm ci
cd ..
node apps/web/scripts/build-feedback.mjs
```

This packages the signed-in application. `bash make.sh preview` builds a separate local example with synthetic data. Keep the example, private checkout and generated bundles out of source control. The launch Worker never uses sample data when an upstream service is missing.

## Availability

- `COMPANY_HOME=true` selects Agent Cloud at `/dashboard` on Accounts. `/dashboard/overview?view=directory` still opens the native workspace overview. The separate web application can own the unscoped dashboard when its edge release switch is on.
- A verified session and current workspace membership are required. The hosted runtime also requires `CLOUD_AGENTS` and an active agents installation. Credentials remain on the server.
- Gateway decisions, events, billing and connections require their respective bindings. A workspace can still open installed products and review account access when a service is unavailable.
- The first load covers up to 100 turns each for 12 recent agents, four at once. Open an individual agent to load its history. Missing or partial data cannot establish a complete cost or a successful run.
