# Taste: the seven gates

Taste is the one judged dimension of the benchmark (docs/benchmark.md, row 12). This rubric is adapted from Heat Ray's
design-review gates (overkill-team, `.claude/skills/a-mode/gates.md`). The design notes those gates cite are kept
outside this public repository; reviewers judge against their own copy and quote it with `path:line`.

## Who reviews

- Two reviewers per gate, each of whom did not build the work. A review by a builder is refused (`builtIt: false`).
- Every failure names the screenshot it was seen in (a file the harness wrote to the report's `shots/` folder) and
  quotes the note it breaks. A failure without evidence does not count.
- A gate fails if either reviewer fails any screenshot with evidence.
- Agreement is measured per gate with Cohen's kappa over the screenshots both judged. A gate below 0.6 is ambiguous:
  it is rewritten before its score counts, and the report says so.

The score is the share of counted gates that pass (7 of 7 is 1). Gates are judged top-down: a gate cannot pass while
a gate above it fails, and a lower failure caused by a higher one is fixed at the higher gate.

## G1 Job: does this product do one human job, obviously?

Look at the first screen a new person sees and the core loop end to end. Passes when the primary job is visible and
reachable from the first screen without explanation, and everything on screen serves the job or gets out of its way.
Fails when the product is a list of capabilities, two things compete to be primary, or a feature exists because it was
easy rather than because the job needs it.

## G2 Ecosystem: does this make everything around it more valuable?

Look at where the work meets the shared services (account, workspace, search, sharing, notifications, the agent
connection), rendered. Passes when the work uses those services instead of rebuilding them and one action powers every
surface it appears on. Fails when a feature has its own private search, share, settings or notification style, an
integration is a dead end, or the same action is implemented twice.

## G3 Structure: can a person always tell where they are and how to get back?

Look at every top-level destination, the deepest path and the way back, each modal state, at phone and desktop widths.
Passes when the hierarchy is shallow and predictable, commands live in stable places, modality always has a clear way
out, and the layout adapts to each width. Fails when a person can get lost or stuck, a command moves between screens,
or a modal interrupts work that did not need it.

## G4 System: is every visual value coming from one system?

Look at three real screens side by side, in light and dark. Passes when every value traces to a token, colour is
semantic, one accent carries the brand, and every corner follows the squircle standard. Fails when a component
hard-codes a colour, size, radius, duration or font, or brand is expressed through decoration.

## G5 Components: does every control behave and look right, in every state?

Look at each touched component's states: default, hover, pressed, focused, selected, disabled, loading, empty, error,
and with long content. Passes when each state reads clearly, button tiers are obvious, feedback is proportional and
recoverable, and nothing jumps when state changes. Fails when a state is missing or unreadable, a disabled control looks
broken, an error has no way forward, or a destructive action has no way back.

## G6 Detail: does it survive a 2x crop?

Look at device-scale-2 crops of edges, corners, icon and label pairs, text baselines, hairlines and nested containers.
Passes when alignment, optical centring, hairlines, padding and nested corners are right and no text is clipped. Fails
when anything looks slightly off at 2x and no note makes it right.

## G7 Fit: does it all belong to one product?

Look at a contact sheet of every captured state beside its untouched neighbours, in dark mode and at the largest text
size. Passes when the same thing looks and behaves the same everywhere, new work matches the best existing screen, and
the copy speaks in one voice. Fails when a screen looks like another product's, or a variant breaks layout, contrast or
meaning.

## The review file

```json
{
  "product": "drive",
  "reviews": [
    { "reviewer": "reviewer-a", "builtIt": false, "gates": { "job": [{ "shot": "shots/drive-new-folder--0--1440-light.png", "pass": true }] } },
    { "reviewer": "reviewer-b", "builtIt": false, "gates": { "job": [{ "shot": "shots/drive-new-folder--0--1440-light.png", "pass": false, "evidence": "two primary actions compete; the note says: \"...\" (notes/path.md:12)" }] } }
  ]
}
```

Pass it to the CLI with `--taste <file>`.
