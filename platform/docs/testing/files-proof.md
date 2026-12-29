# Checking two new files against the deployed bucket

Use this optional check only after an approved production release. It writes to the production Admetos app and consumes storage. It can raise the daily storage peak, trigger scanning, incur provider charges and produce normal audit events. Use a dedicated, idle test team, a test user allowed to create private files and an authorized operator workstation. Do not select a customer account. For an isolated local rehearsal use [files:session](files-session.md).

## Before starting

1. Run the [inventory and reconciliation](../runbooks/files-recovery.md#check-a-deployment) for production. This procedure uses that same operator environment and expected bindings. Include read access to the Files bucket's objects. The application session performs the writes. The Cloudflare API token is used for reads and fixed D1 SELECTs.
2. Set `FILES_CHECK_PERSON_ID` to the registered test person's `usr_` identifier and `FILES_CHECK_WORKSPACE_ID` to the approved test team's `org_` identifier. Do this in the secure operator environment. Use an exact account ID, not a name or email. Supply no sign-in password, session, login code or token as an argument.
3. Allow 9 MiB of available space, inspection of an object slightly larger than 8 MiB, R2 reads, two full downloads per file and repeated inventory queries. Check the effect on billing first.
4. Use a private interactive terminal, the checkout corresponding to the release, Node 24 and a sandboxed Chromium with a visible desktop. Install the workspace with the frozen lockfile. Use the Playwright browser installation or set `CHROMIUM_PATH` to the trusted Chromium binary. Keep debugging and tracing off.

~~~sh
pnpm --filter @admetos/e2e files:proof --production --add-private-samples
~~~

## During the check

Sign in through the normal Accounts page in each fresh browser context. Open Files in the same approved test team each time. Press Enter at each terminal prompt when ready. The command checks the user, workspace and distinct session contexts before creating any folders. Enter `ADD` only after verifying the destination. It checks the deployment again and binds every storage request to the reviewed session context. Leave both windows open and refrain from switching workspaces until it finishes.

The tool creates one randomly named folder under **Only me** and prints its generated name for cleanup. It creates a unique text marker and a short, silent WebM with random padding in an EBML Void element. The video needs two parts. It checks recovery after the last part arrives first, repeats completion and checks used space, reservations and the daily peak. Both sessions download the original and request a video range spanning the R2 part boundary. SHA-256 must match throughout.

A fixed D1 query verifies the private folder, creator, inspection and exact first versions of both samples. It returns counts. For the two-part video it checks the storage digest, SHA-256 over the two ordered binary part digests. This differs from the full-file SHA-256 used for R2 and both downloads. Only after both counts pass does the tool stream the two newly generated R2 keys directly from the provider and compare their digests. It lists no objects. The final reconciliation must also pass. Closing the windows discards the temporary browser profiles. The command does not revoke other sessions, remove data, change access, deploy code or configure cloud resources.

## After the check

- Record the release, date, pass or failed step and expected bytes in the authorized operations record. Keep provider credentials, identifiers, cookies and raw responses out of reports.
- Review the printed folder even if the run stopped early. If needed, check pending transfers. Avoid rerunning during an outstanding reservation.
- Return to the [release checklist](../runbooks/files.md#verify-the-actual-account) for a second member, linked product, trash, restore, approved deletion, cleanup queue and ledger. Delete only the reviewed test samples. Permanent deletion may leave a daily peak unchanged.

The operator check targets the registered production Web origin. No arbitrary origins, alternate callback URLs or preview identity shortcuts are accepted. The local acceptance suite exercises the same storage and comparison code against local D1 and R2 behind an offline provider transport, including mismatched identity, altered evidence and incorrect object bytes.
