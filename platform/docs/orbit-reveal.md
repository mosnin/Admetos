# Admetos · first arrival

This review branch extends [Orbit](orbit.md) with [Reveal Pro](https://github.com/mosnin/product-pro/blob/bafa889219b18052a1fb5f6c0b4bdc817ea5b0d2/docs/reveal.md). The standard build keeps its short transition. The candidate adds the licensed motion and original soundtrack only when the build requests them. No production setting changes here.

## What happens

**Orbit v6 was rejected in full. The owner rated it 0/100.** Keep this replacement in review. The face and constellation have been removed. The setup surface and welcome use the same glass orb shader with the existing saved identity palette.

A verified person completes a direct signup. Open workspace starts a fictional overnight decision. At 11:48 PM someone asks where to launch. A map illuminates twelve cities while research, finance and strategy compare them. The 6:00 AM example suggests Tokyo. It is a creative illustration, not business advice, production data, an agent run or a permission grant. The same horizon frames the saved agent in the dashboard welcome. For a deferred choice, keep the owner's initials, omit any agent name and open the creation path.

| Time | SnapCN Pro component | What to verify |
| --- | --- | --- |
| 0.48–3.16 s | Glow Pullback | First word in close, then whole question in the account typeface |
| 2.84–8.42 s | Glow Map | West-to-east reveal, twelve pulses and a camera move towards the answer |
| 3.41–8.16 s | Task Stream | The actual agent name where it fits, the team's three tasks and the check animation |
| 8.05–11.8 s | Ember Reveal | Brush, resolving city, reason and dawn over the account horizon |

The host supplies the clock, the live camera between scenes, the horizon and existing identity. Each scene imports its installed component. The build fails if any of those modules contributes no code. Without the motion bundle the runtime releases the account immediately after a short load allowance. Do not bring back a text-only fallback.

The authenticated first-save request can ask for a reveal. The insert that claims the existing setup intent still decides which request wins. A fresh successful response carries a presentation receipt. Exclude this receipt from idempotent storage and the general setup API. Reject duplicate presentation on retries, previous completions, later agent creation, login and returns to another app. No new database table, permissions, tools, workers, model calls or agents are needed for the animation.

The account page uses one elapsed-time clock. Sound starts in the existing gesture. Missing graphics, blocked audio, save-data, backgrounding and reduced motion cannot prevent navigation. A short-lived tab receipt allows the dashboard to show the welcome once. Consume it before importing the greeting. Match the subject and personal workspace and resolve the agent against the signed-in dashboard data. The receipt conveys no authority. A missing or stale receipt means normal entry.

## Build a candidate

Use the normal platform dependencies. In a separate private shadcn project with the authorized SnapCN registry, install the Pro components. Use a private root with React, React DOM, Remotion and esbuild matching the account motion build. Keep registry files and the private credential out of this checkout.

```sh
npx shadcn@latest add @snapcn/glow-pullback @snapcn/glow-map @snapcn/task-stream @snapcn/ember-reveal
```

From the platform directory, point PRIVATE_UI to that project. Point ADMETOS_REVEAL_DIR at private build inputs containing the private arrival.m4a. The private review project includes that mix under dist/first. The candidate uses the identical title bundle and mix. The title adapter binds the actual InterDisplay font and feeds the local scene clock into the installed components.

```sh
node apps/web/scripts/reveal/build.cjs "$PRIVATE_UI" "$ADMETOS_REVEAL_DIR/titles.js"
bash company/make.sh accounts
node apps/web/scripts/build-feedback.mjs --worker /tmp/orbit-review.mjs --company --reveal
node --test apps/web/scripts/reveal/media-response.test.mjs
(cd apps/accounts && ../../node_modules/.bin/vitest run test/orbit.test.ts test/setup.test.ts)
```

The motion build requires the explicit --reveal option, alongside --company for the Worker target. Omit --reveal to package the standard experience. Never put the input directory under a public asset root or publish the private registry responses.

## Acceptance

Check the audio-on path on a physical phone with the final tap and upward gesture. Check silent devices, reduced motion, interrupted navigation, failed media loads, a simultaneous finish in two tabs, skip and later creation, and return to the requesting app. Confirm the welcome opens the actual registered agent list, the new identity has zero grants, and the illustrated decision did not create records. The private sample uses simulated account and service data. It does not establish production behavior or owner approval.
