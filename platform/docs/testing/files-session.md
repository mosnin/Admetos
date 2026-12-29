# Signing in to Files on a local Worker stack

Run from `platform/` after installing the workspace with its frozen lockfile. Use Node 24, an installed Chromium and OpenSSL with `req -addext`. The full `pnpm --filter @admetos/e2e files` suite performs these steps as well.

~~~sh
pnpm --filter @admetos/contracts build
pnpm --filter @admetos/sdk build
pnpm --filter @admetos/web build
pnpm --filter @admetos/e2e files:session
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

This test covers the integrated branch locally. The [Cloudflare rollout checks](../runbooks/files.md#verify-the-actual-account) cover real DNS, secrets, bucket privacy, database identities, operator configuration and delivery. The [Candor acceptance check](files.md) verifies the product's own evidence form. Browser and provider latency measured on this local stack do not set production service levels.
