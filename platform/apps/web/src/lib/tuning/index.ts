// Live tuning: the one door to DialKit (MIT, dev only). Every tuned value in the app is declared through this
// module and nowhere else imports DialKit.
//
//   const v = useDialKit("Steps", STEPS, { id: "steps" });
//
// Development: `./dev` is DialKit itself, so the panel (mounted once by <TuningRoot />) edits the value live, and
// DialKit's Vite helper can write a tuned value back into the config it came from. The hook keeps DialKit's
// name on purpose: Save finds a declaration by that name, so renaming it here would turn Save off.
//
// Production (`vite build`) and tests: vite.config.ts and vitest.config.ts point `./dev` at `./stand-in`, which
// returns each config's defaults and renders no panel. No DialKit code or CSS ships; test/tuning.test.ts holds
// the stand-in to what DialKit itself resolves, and test/tuning-bundle.test.ts checks the built bundle.
//
// A config is plain data (`satisfies DialConfig`) declared next to the thing it tunes, each value starting at
// what the product shipped. Ranges stay inside the motion standard (platform/docs/design/STANDARD.md): UI
// motion under 300 ms, sheets without bounce.
export { TuningRoot, useDialKit } from "./dev";
export type { DialConfig, ResolvedValues } from "dialkit";
