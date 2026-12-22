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
