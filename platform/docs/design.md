# Admetos design system

The dashboard should answer three questions at a glance. Where can I work? Which apps and agents are active? What can I do next?

## Reference and scope

[Ingot UI Auton](https://ingotui.com/systems/auton) supplies the reference for the navigation, metrics and operational lists. Auton specifies Geist and blue `#2563EB`. The [Ingot icon registry](https://ingotui.com/r/icons.json) supplies the home, layers, code, profile and lock artwork. The other measurements and colors below document the Admetos implementation, measured or chosen from the public reference. Private Figma variables and component source were unavailable for comparison.

The public Ingot initializer supplied the Loopo theme. The shared Admetos interface uses Ingot token names with values chosen for Auton. Server rendered HTML keeps the account and verification flows usable without JavaScript. All font and interface assets come from the same origin.

## Product entry

1. Open **Dashboard** from the site or account settings. The sign in flow returns to the requested destination.
2. Show **Overview** with real workspaces, active app installations, active agents and account protection. Display zero when nothing is connected. Never fabricate trends, sample users or operational activity.
3. **New workspace** opens a form in place of the primary action. A failed submission keeps the name and handle. Success returns to the workspace list. The workspace name opens its management page.
4. **Administration** is visible only to platform owners. The owner verifies an authenticator code before seeing user data. Keep the wordmark, navigation, working width and controls consistent when changing scope.
5. Account settings remain a separate destination. App registration appears inside the owner console only with an additional operator grant.

## Tokens

Geist Latin variable weights 100 through 900 are hosted locally under the SIL Open Font License. Use system UI for missing characters. Use tabular figures in reports.

| Role | Light | Dark |
| :--- | :--- | :--- |
| Page and sidebar | #FAFAFA | #151619 |
| Working surface | #FFFFFF | #1C1D21 |
| Divider | #E6E6E7 | #33353B |
| Main text | #19191B | #FAFAFC |
| Secondary text | #626268 | #B1B4BC |
| Link and focus | #2563EB | #8BB6FF |
| Selected tint | #EDF5FF | #152947 |
| Hover | #F5F6F8 | #262930 |

The implementation maps the Ingot page, surface, line, ink, muted, hover and accent roles to the existing console controls. Use semantic success, warning and danger roles with explicit text. Never communicate a restriction by color alone.

## Layout

* Desktop uses a 232 px sidebar, 60 px header and main content up to 1480 px wide. A single hairline separates the navigation from the working surface. The content gutter is 26 px.
* Below 951 px the navigation wraps above the work area. Sign out stays reachable. The desktop breadcrumb disappears and headings stay visible.
* At 660 px and below, four metrics form two columns. Stack action fields and allow email addresses, names and identifiers to wrap. Use 16 px text inside phone inputs.
* The view heading is 26 px. Section headings are 16 px, body text 14 px and supporting text 13 px. Metric values are 30 px on desktop and 26 px on phones.
* Use a 24 px icon grid, 1.5 px strokes and rounded caps. Render navigation icons at 17 px with text labels.

## Components and behavior

**Navigation.** Show the active destination on a raised surface with a 9 px radius and a visible focus outline. Retain keyboard skip navigation and a direct return to Overview.

**Metrics.** A contiguous strip with thin dividers lets four values share a baseline. Use the actual metric scope as a caption. A single verified account does not justify a trend chart. Use a donut only for real, mutually exclusive parts of a named total, with an accessible list of the same counts.

**Lists.** Give each section a heading and count. Rows use a 65 px minimum height in an 18 px container. Use the main label as the link, a short second line for context and a text badge for state. Each workspace shows membership, app and agent counts. Only managers see a workspace audit link.

**Administration.** Exact email or ID search submits in the request body. Display account status, verification, workspaces, active session count and recent changes. Preserve separation between platform and workspace permissions. Exclude credentials, authenticator data, IP addresses, device strings and customer content.

**Consequential actions.** Require a selected action, a reason and typed email confirmation. State the effect before submission. A stale view requires review of the latest record. Suspension ends sessions and revokes stored grants and AI client keys. Restoring access requires fresh sign in. Existing signed tokens may still be accepted until expiry.

**Verification.** Owners enroll with the setup key on their own device. Never generate the setup image on a third party service. A current authenticator code unlocks a single browser session for ten minutes. Backup codes belong in private storage. Losing an enrolled owner device requires separate identity recovery.

## Review before expansion

The original entry opened personal settings. A guided checklist would make setup explicit but slow returning users. A command field would reduce steps for familiar actions but hide available work. The current overview keeps actions visible with a clear destination after each one.

Validate on a 390 px phone and a 1440 px desktop. Check both color schemes and keyboard navigation. A new user should find their workspace without assistance, recover from a duplicate handle and explain what is connected. Ask a platform owner to find administration and describe which account a confirmation will affect. If either person cannot identify the destination or target, revise the navigation before adding more metrics.

The implementation lives in the Accounts dashboard, platform style and administration modules. The product record in `docs/product/dashboard.json` tracks the remaining independent verification work.

## Motion, sound and touch

[Shared product guidance](https://chatgpt.com/space/page_8e9acb9067c4819185d4c5b0cd730a43) · [Sound engine](../apps/web/src/lib/feedback/sounds.js) · [Progressive blur](../apps/web/src/styles/progressive-blur.css)

When a new user finishes setup, the dashboard opens from the action they pressed. The native form submits only four normalized coordinates for the effect. Successful setup at the dashboard returns them in a fragment. Consume and clear it immediately. The React setup flow passes the rectangle in memory. The regular login, OAuth handoff and administration keep their existing destinations.

Use [Distortion Waves](https://libraries.dev/waves) on the overview only. Favor a vertical wave for an action in the bottom portion of the viewport and a horizontal wave on the left edge. Use a ring elsewhere. The accent is #2563EB in light mode and #8BB6FF in dark mode. The interactive shell remains underneath the temporary inert copy. Skip the effect for reduced motion, missing WebGL2 or a major graphics performance caveat. Cap the render target at 1.4 million pixels. Input, resizing or leaving the page ends it. Never capture passwords, account settings, administrative details or verification codes.

### Feedback

Use one audio context for [Cue Sounds](https://sounds.cuedesign.space). Preserve the MIT notice for the jiggicons renderer. Give a control one semantic cue per action. Keep previews separate from mutations. A tap on a destructive control communicates intent. Only a visible result can confirm the change.

| Event | Voice | Mobile touch |
| --- | --- | --- |
| Button or disclosure | clothTouch | Light |
| Setting applied | ripple | Medium |
| Destructive action | trashDrop | Medium |
| Cancel or dismiss | sunrise | Light |
| New alert | deepThink | None |
| Increase | checkout01 | Light |
| Decrease | checkout02 | Light |
| Page navigation | tapePeel | Light |

Use [Web Haptics](https://haptics.lochie.me) with 15 ms at intensity 0.4 for light touch and 25 ms at 0.7 for medium. Leave debug audio off. In My account, provide separate sound and touch switches. Start audio at 40% and permit changes in steps of 10. Audio follows user interaction. Muting stops the graph. Playback and touch are optional and cannot delay a submission or navigation.

### Content edges

Place the two decorative containers after the scrolling content, once per shell. Each has eight children from blur 1 through 8 with both standard and prefixed masks and backdrop filters. Keep the authored stops, radii and order in the shared CSS. Height is 200 px or 160 px through 680 px viewport width. Each edge extends 32 px beyond the viewport. Set pointer events to none and hide both edges from assistive technology.

Keep the bottom present and reveal the top across the first 48 px of scroll. The native view uses the root timeline. The React shell exposes its scrolling panel with a named timeline. Without CSS scroll timeline support the top stays clear. Without masking or backdrop filters omit both effects. Maintain clear edges for forced colors, reduced transparency and print. Reserve space after the last action. Use the content offset for the sidebar, keep persistent controls above level 10 and let the sidebar blend an 8% accent tint into its own surface by 47% of the gradient.

### Navigation and product access

Use one sidebar for the workspace, its products, operations and settings. The Accounts layout reserves 232 px for it. At 950 px or narrower, Menu opens a native drawer with Escape and outside dismissal. If the browser cannot open a popover, keep the links in the page. Preserve the selected workspace between product, agent, activity and approval views. Authorize membership on every request.

Keep catalog availability, installation and permission separate. Use the shared ecosystem registry for product sites. Show connection status from active workspace installations. Let administrators review permissions before connecting an available product. Keep the full list reachable even in a new workspace.

### Sign in and first entry

Use the shared two layer SVG floor behind the form. The colors come from the sign in artwork and meet the blue of the arrival wave. Sample the same phase for the transition. Keep animation below 31 frames per second and pause off screen, in hidden tabs and with reduced motion. Keep both layers decorative. Never copy form inputs into the transition.

### Agent activity

Group the roster, pending approvals and decision timeline by workspace and agent. Active and revoked describe access. Show execution only from events. Managers can read workspace changes and call totals. Members can open reviewable requests within their existing permissions. Govern records approval decisions. An unavailable feed must stay distinct from an empty one.

Use task spans for parallel lanes and a real session stream for live steering. Only display latency, budgets, confidence and sources with supporting observations. A history view can offer undo once an application provides a verified reversal and a dependency check.

### Building and checking

From the platform directory, run `node apps/web/scripts/build-feedback.mjs` to create the shared static assets used by Accounts. The Accounts Wrangler build runs this automatically. The alternative `--worker <output.mjs>` embeds those same assets in a single Worker module for deployments retaining an existing asset manifest. The React dashboard bundles the shared sources directly.

Test setup once and verify an ordinary return stays still. Preview every sound, mute both channels independently, and reload. On a physical phone compare the two intensities. On a narrow phone and a desktop scroll to the last action and back, then check focus at both edges. Test both themes and the reduced motion setting.
