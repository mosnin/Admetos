# Admetos product standard · Apollo Design

Apollo Design supplies the Orbit foundation, React controls and Bencho interactions used in this repository. The [surface map](MAPPING.md) ties each choice to a real user task. The [icon policy](icons.md) covers client marks and actions. Older design notes in historical decisions describe their own release.

## Start with the person

Open each screen on the work a person can do there. The home page shows their workspace, recent activity and apps. Drive opens files. An approval opens the actual request. A client package lets the person inspect its files before installing. A setup flow states the workspace, the identity being configured and the next decision.

Keep workspace access, an individual integration, the client package and a saved grant separate. Only the responsible service can change access. A listing or a completed checklist never becomes a connected badge. Keep consent and revocation usable with keyboard input and without client-side JavaScript.

## Use Orbit

1. Start with [the shared stylesheet](../../packages/site-kit/apollo.css). Its [canonical CSS](../../apps/accounts/public/assets/apollo.css) lives beside the self-hosted Inter font so a script-free sign-in page and the React app resolve the same controls. In the workspace, utility aliases point to these semantic roles.
2. Use [Orbit components](../../apps/web/src/apollo/components) for identity, labels, selections, copying and loading. Use the [Bencho controls](../../apps/web/src/apollo/bencho) where the behavior helps someone finish the task. Keep each screen's content and layout particular to its job.
3. Translate controls to native inputs, labels, links, progress elements, lists, tables, details or dialogs when a host limits scripts. Preserve the server's form method, exact field names, action, expiry, nonce and recourse when a dependency is unavailable. A stricter embed policy takes precedence over optional motion.
4. Keep display names separate from stable identifiers. The user sees the action and its consequences first, with the exact tool name, registration fingerprint or destination available for inspection. Render returned product content as data. No executable fields, auto-followed links or embedded credentials.
5. Keep private gallery sources, commercial components, shader files, example media and paid artwork out of public distributions. Maintain the [licenses and adaptation notices](../../apps/web/src/apollo/NOTICE.md). The design checkout remains read-only.

| Purpose | Orbit roles and conventions |
| --- | --- |
| Structure | `--orbit-page`, `--orbit-canvas`, `--orbit-card` and `--orbit-floating` separate the page, workspace, content and overlays. Use `--orbit-line` for grouping and `--orbit-edge` for controls. |
| Text | `--orbit-ink` for the task, `--orbit-secondary` for supporting facts and `--orbit-mono` for literal settings, IDs and file content. Allow long names and identifiers to wrap. |
| Decisions | `.orbit-button` for a clear next action. Use outline or secondary for alternatives. Include text with status, danger and warning treatments. Show effects, recipients and applicable costs before committing. |
| Fields | `.orbit-field` with a persistent name and associated explanation. Keep the focus outline on the complete field. Use native validation as a convenience. The service validates every submission. |
| Navigation | `.orbit-segments` for a small set of views. Use real links for navigation and named buttons for actions. Indicate active state. Make mobile actions reachable above the dock. |
| Motion | Quick out at 120 ms for input feedback, out quart at 200 ms for small transitions and in-out cubic at 320 ms for larger moves. Use the selected control’s motion where it carries meaning. Honor reduced motion and keep the final state legible. |
| Appearance | Light and dark use semantic roles. A system setting works on script-free pages. In the app, switching appearance changes presentation only. Respect tenant marks and validated branding in Candor. |

## Ready for a customer

A person using a phone or keyboard can reach the same decision and read its result. A dialog returns focus, long values are inspectable, and a failed copy offers selectable text. A stopped service leads to an honest recovery path. Keep form state on a failed operation where safe, avoid displaying secrets again, and never retry an uncertain external action automatically.

Before launch, follow the [release checklist](../../../IMPLEMENTATION.md) with a real workspace and a permitted host. Local screenshots or a complete ZIP cannot establish live access.
