# Admetos · first arrival

This review branch extends [Orbit](orbit.md) with [Reveal Pro](https://github.com/mosnin/product-pro/blob/78b232499e084dce8cf72a508e5b336960e3e74d/docs/reveal.md). The standard build keeps its short transition. The candidate adds the licensed motion and original soundtrack only when the build requests them. No production setting changes here.

## What happens

A verified person completes a direct signup. The final Open workspace gesture releases their existing agent from the onboarding orbit. A team illustrates how agents can coordinate around a goal. Its paths form a single world at the orchestral peak. At twelve seconds the page hands off to the real dashboard. Its welcome uses the same Earth, prism and agent renderers. View agents opens the registered identities. If the owner deferred the decision, keep their initials through the shot and offer the existing creation path.

The authenticated first-save request can ask for a reveal. The insert that claims the existing setup intent still decides which request wins. A fresh successful response carries a presentation receipt. Exclude this receipt from idempotent storage and the general setup API. Reject duplicate presentation on retries, previous completions, later agent creation, login and returns to another app. No new database table, permissions, tools, workers, model calls or agents are needed for the animation.

The account page uses one elapsed-time clock. Sound starts in the existing gesture. Missing graphics, blocked audio, save-data, backgrounding and reduced motion cannot prevent navigation. A short-lived tab receipt allows the dashboard to show the welcome once. Consume it before importing the greeting. Match the subject and personal workspace and resolve the agent against the signed-in dashboard data. The receipt conveys no authority. A missing or stale receipt means normal entry.

## Build a candidate

Use the normal platform dependencies. In a separate private shadcn project with the authorized SnapCN registry, install the Pro components. Use a private root with React, React DOM, Remotion and esbuild matching the account motion build. Keep registry files and the private credential out of this checkout.

```sh
npx shadcn@latest add @snapcn/manifesto @snapcn/word-settle
```

From the platform directory, point PRIVATE_UI to that project. Point ADMETOS_REVEAL_DIR at private build inputs containing the approved arrival.m4a. The private review project includes that mix under dist/first. The candidate uses the identical title bundle and mix. The title adapter binds the actual InterDisplay font and feeds the local scene clock into the installed components.

```sh
node apps/web/scripts/reveal/build.cjs "$PRIVATE_UI" "$ADMETOS_REVEAL_DIR/titles.js"
bash company/make.sh accounts
node apps/web/scripts/build-feedback.mjs --worker /tmp/orbit-review.mjs --company --reveal
node --test apps/web/scripts/reveal/media-response.test.mjs
(cd apps/accounts && ../../node_modules/.bin/vitest run test/orbit.test.ts test/setup.test.ts)
```

The motion build requires the explicit --reveal option, alongside --company for the Worker target. Omit --reveal to package the standard experience. Never put the input directory under a public asset root or publish the private registry responses.

## Acceptance

Check the audio-on path on a physical phone with the final tap and upward gesture. Check silent devices, reduced motion, interrupted navigation, failed media loads, a simultaneous finish in two tabs, skip and later creation, and return to the requesting app. Confirm the welcome opens the actual registered agent list, the new identity has zero grants, and the illustrated team did not create records. The private sample uses simulated account and service data. It does not establish production behavior or owner approval.
