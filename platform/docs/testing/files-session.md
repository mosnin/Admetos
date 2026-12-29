# Signing in to Files on a local Worker stack

Run from `platform/` after installing the workspace with its frozen lockfile. Use Node 24, an installed Chromium and OpenSSL with `req -addext`. The full `pnpm --filter @admetos/e2e files` suite performs these steps as well.

## Try Files inside Admetos

Use a machine with a desktop display. This builds the required packages and opens two disposable signed-in windows. Allow time for the local Workers to start and initialize their stores.

~~~sh
pnpm install --frozen-lockfile
# Only when Chromium is missing
pnpm --filter @admetos/e2e exec playwright-core install chromium
pnpm --filter @admetos/e2e files:local --pair
~~~

Wait for the terminal to say the windows are ready. The hostnames end in `.test`. Never enter a real email address, password or other credentials. The command completes sign-in using disposable local identities. Only use public samples. Email delivery and malware inspection are simulated. The exercise caps individual uploads at 64 MiB.

1. Amelia opens **Only me** in **Field Studio · Local test**. Edit the workshop brief, review the materials workbook, run the slides or open the photo and video. Open **Workshop** for the CSV and audio file. The signed-in Files API uploads these samples to the local store.
2. Casey starts in **Workspace** in a separate browser context. Open **Field Studio** to see the shared crew note. Casey has no access to Amelia's private files yet.
3. In Amelia's window, open **Actions for Field notes.md → Share**. Add `casey@example.test` with **Can comment**, then open **Shared with me** in Casey's window. Remove the grant in Amelia's window and refresh in Casey's window to check that the file is inaccessible.
4. Create a folder or drop a few public samples onto **Only me**. Open Storage to see actual usage. Visit **Chat → Ask Files** to try choosing a saved file within Admetos.

Omit `--pair` for one account. Use `--empty` for a blank workspace, `--built` to reuse current Web, SDK and contracts builds, or `--check` to run the two-account exercise headlessly and exit. Close every test window or press Ctrl+C in the terminal to stop. Local test stores and browser profiles are temporary. Any file saved separately on your device remains there.

Chromium uses an ephemeral loopback certificate, a private profile and the hosts `app.admetos.test`, `accounts.admetos.test` and `drive.admetos.test`. Navigation outside these hosts is blocked. There are no changes to your hosts file, system certificates, personal browser, Cloudflare account or production registrations. Remote services and live billing are unavailable in this exercise. The local test is separate from [live storage verification](files-proof.md).

## Automated sign-in and product checks

~~~sh
pnpm --filter @admetos/contracts build
pnpm --filter @admetos/sdk build
pnpm --filter @admetos/web build
pnpm --filter @admetos/e2e files:session
pnpm --filter @admetos/e2e files:editor
~~~

## What runs

The test builds the Web, Accounts, storage and Collab Worker entry modules selected by their checked-in Wrangler files. Miniflare runs them under workerd with the SQLite Durable Objects, private service bindings, local D1 and R2. The test applies every SQL migration in each store, loads the built Web assets and applies the SPA response headers. It starts with an empty test database. A test-only RPC fixture registers the Web and Candor manifests and creates two members and two teams. The browser creates personal storage through the ordinary Files workspace flow.

The test uses the registered HTTPS hostnames only inside its own Chromium process. It maps them to a random loopback port with an ephemeral TLS key. Other DNS lookups in this browser are disabled. No existing browser profile, external login, live bucket or Cloudflare credential is used. The relay preserves the browser's navigation mode and separate cookies. The only code delivery is an in-memory mail transport. A private test scanner reads the exact bytes and returns selected results. Use the [scanner checks](../../apps/drive/scanner/README.md) for the real engine.

Never deploy the relay or fixture scripts, send real credentials to this test or point a personal profile at it. Test storage lives under a fresh temporary directory for the life of the run. The runtime is disposed before that directory is removed. Debug output and optional screenshots are local test data.

## Assertions

1. Sign in through the Accounts email form, submit its one-time code, finish OAuth with PKCE and open Files with the Web session cookie. The form's Origin check is enforced. Sign-in redirects may carry a nonce or code. The test never logs the redirect query.
2. Create a private folder in a team, upload a text file and compare the original SHA-256, scanner input, D1 version and stored R2 bytes. Verify a partial HTTP read, used space and released reservations.
3. Try replacing that revision during a scanner outage, with an incomplete read and with a rejection. Check the original revision, bytes, used storage and reserved space after each attempt.
4. Sign in as a different member. Verify private access is denied, share as a commenter in the UI and open the shared item. In the Files panel in Chat, ask about the exact version and follow up on the same topic. Save the cited excerpts as a private Markdown note. Verify the source link, absence of prompt text, scanner digest, denied second login and combined storage accounting. Exercise a mention, a Collab reply and an access decision. Revoke permission and check content and discussion access again. These checks use the actual local Accounts, Files and Collab Workers. They require no agent conversation and exercise no external message delivery.
5. Close the app pages, stop every Worker and start a new runtime using the test stores. Check the two browser sessions, original bytes, accounting and revocation. Sign in through the password form in an independent context and open the same file. Check that an interrupted upload has the same reservation, requires a fresh review and finishes without resending acknowledged parts. Check the final private bytes and reclaimed reservation.
6. Switch between the two team spaces and personal Files. Verify that a request from a stale tab cannot write, that a same-named personal file remains private on reload and that the independent team session stays usable.
7. Install Candor, obtain a signed product token, deny an unapproved read and allow a specifically approved selection through the Files SDK. Uninstall Candor and reject the same token. Remove the member from Accounts and verify Files and Collab deny further requests.
8. Create a [test sample pair](files-proof.md) with two distinct logins, recover a partial WebM transfer, repeat completion and cross-check both signed downloads, a video range crossing a part boundary, daily peaks and D1 records with the R2 digests. Check that the other member cannot read the samples. Deliberately alter the evidence and test a corrupted object.
9. Sign out from the Admetos workspace menu. Verify that the former browser session no longer works and the other login still does.

## Opening in a registered editor

The second command installs the test-only Notebook manifest in a separate empty workspace. Accounts issues the installed credential. Two members sign in to Web through Accounts. An isolated TLS host represents the product's own signed-in member using a random test cookie. Only its server calls the Files SDK with the app credential. It uses the real `takeFileAction` and `openAction` flow. This is a compatibility check for the Files integration. It does not authenticate or certify a third-party vendor.

- Create a private folder and upload a note in Web. Cancel a review, open the selected version, reject a copied fragment presented by the other member and save a revision. Return to the original preview and open the previous version.
- Reopen the editor with its existing expiration. Simulate a competing save. Check that the draft survives a conflict and the latest revision remains intact.
- Open a read-only review, change the source again and verify each connection sees the right version. Revoke one from a narrow preview, check that the other still works and confirm the original folder. Check five permission and preview states with axe.
- Compare the exact receiver digest, file ID, version and return location for PDF, Markdown, TypeScript, TSV, ZIP, DOCX, PPTX, XLSX, ODT, PNG, WebM and WAV. These tests check handoff. Separate format tests cover rendering and editing inside Files. Remove the installation and verify the app credential stops working.

This test covers the integrated branch locally. The [Cloudflare rollout checks](../runbooks/files.md#verify-the-actual-account) cover real DNS, secrets, bucket privacy, database identities, operator configuration and delivery. The [Candor acceptance check](files.md) verifies the product's own evidence form. Browser and provider latency measured on this local stack do not set production service levels.
