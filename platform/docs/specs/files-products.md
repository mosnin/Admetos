# Files for linked Admetos products

Use `@admetos/sdk/files` in a product already installed in the current Admetos workspace. All browser interactions take place at the Files route in the signed-in Admetos shell. The product keeps its own access token on its server. This works with an exact registered HTTPS origin. Configure the Files worker’s `FILES_ACCOUNTS` service binding to the Accounts installation directory.

Files checks the recipient's delivery policy before returning even a folder name or a reference that follows future edits. A workspace manager's own exemption cannot release metadata to a blocked app. A reference alone gives no permission to open the content. Publish storage before Web during an upgrade. A storage binding without the recipient check will reject picker selections in the new Web worker.

## Handle partial selections

`pickFiles` returns `null` on cancellation. Otherwise, attach only the entries in `files`. When a selection partially succeeds, `failed` pairs a requested ID with a public error label. A batch can succeed even when one file became inaccessible between review and confirmation. Avoid retrying the whole batch, since the successful items may already have copies or grants.

Treat `not_found` as unavailable to the recipient. It does not disclose whether a file exists. For `conflict`, invite the person to review the current version. For `full`, check the destination's capacity. Use a generic message for an unfamiliar label. The picker never grants access through a failed entry.

## Connect an installed product server

An operator registers the product manifest with `drive:app`. The workspace administrator grants the scope through installation. A registration created before Files support needs a refresh through the same registration flow. Keep the existing app ID and secret. Registering an updated manifest with the same ID keeps the client unless an operator explicitly rotates it. Approve any new scope through the installation flow.

Only the confidential web client receives a Files resource link for attachments. Each request to the token endpoint must use the Files audience alone. Never put the client secret, bearer, or upload credentials in a picker message, page URL, browser application or mobile client. Get the workspace from the authenticated product session and confirm that the picker returned the same workspace. Use a server-side access token for that workspace only.

```ts
import { DRIVE_AUDIENCE } from "@admetos/contracts"
import { appToken } from "@admetos/sdk/auth"
import { filesClient } from "@admetos/sdk/files"

const client = filesClient({
  accessToken: async () => (await appToken({
    issuer: env.ISSUER,
    clientId: env.CLIENT_ID,
    clientSecret: env.CLIENT_SECRET,
    org: session.workspace,
    resource: DRIVE_AUDIENCE,
    scopes: ["drive:app"]
  })).access_token
})
const selection = await client.selection(approvedGrantId)
const content = await client.read(selection.file)
```

Cache an unexpired token only within the same workspace and client. A token alone can open that app’s attachment space. Access to a user’s original requires the exact approved selection, still within its expiration period. A reference opens in the signed-in Files interface. The person’s ordinary code or refresh grant at the product cannot be exchanged for the Files audience. The store verifies active installation, client, declared and granted scopes and the grantor’s current authority. Revoking a selection removes access to the original. Independent copies have their own lifetime.

Use the [integration test](../../e2e/test/files.test.ts) to exercise a real issuer and SDK on a local test account, including range reads, a private original, per-file revocation, comments and uninstall. The [Accounts tests](../../apps/accounts/test/files-authority.test.ts) cover scope removal, public clients, expired sessions and revoked agents.

## Save an export or request sharing

Add `drive:app` to the requested scopes and declare the supported actions in the application manifest. Register the manifest and install the app with that scope. These declarations enable the consent screens. They do not grant access to any library or original.

```json
{
  "fileActions": {
    "create": [
      { "id": "note", "label": "Save a note", "type": "text/plain", "extensions": [".txt"], "maxBytes": 50000 }
    ],
    "share": true
  }
}
```

A product can register up to ten distinct creation actions. Each declares one exact media type, one to eight extensions, and its own byte ceiling within the Files limit. Use the type Files can verify from the uploaded bytes. For example, export a PDF with `application/pdf` or a UTF-8 text file with `text/plain`. ZIP-based Office formats use the `application/zip` container type and a matching Office extension. The extension selects a reader that checks the package. The account’s quota, inspection service and budget can set lower limits.

From a user click, open one of these flows with the current OAuth subject and workspace ID. Set `webOrigin` only when running against another trusted Admetos deployment.

```ts
import { createInFiles, shareInFiles, filesUrl } from "@admetos/sdk/files"

const person = session.sub
const workspace = session.org.id
const product = { app: "notes", workspace, person }

async function onSaveClick(text: string) {
  const file = new File([text], "Meeting notes.txt", { type: "text/plain" })
  const saved = await createInFiles({ ...product, action: "note", file })
  if (saved) return filesUrl(saved)
}

async function onShareClick(fileId: string, memberId: string) {
  return shareInFiles({
    ...product, fileId,
    recipients: [{ userId: memberId, role: "commenter" }]
  })
}
```

- A save creates a new independent copy. The person chooses a writable location, can change the name or keep both copies, and reviews inherited access and storage. Folder IDs, prior names and audience details stay in Admetos. A successful receipt includes a reference with the workspace, URN, ID, version, name, size, type and latest-version tracking. No grant, token or blob URL is returned. Use the picker to explicitly authorize reading or editing.
- Sharing lets the person change suggestions and review current access. Up to eight active workspace members can receive viewer, commenter or editor rights. Stronger access stays in place and upgrading a direct grant preserves its expiry. No invitation email is sent. The product receives only `granted`, `unchanged` or `canceled`. An app cannot use the result to discover which people or roles were chosen. Recheck actual access before delivering content.
- Closing the window cancels the handshake. A lost reply or a closed window after confirmation is not proof that the write was canceled. Check Files before repeating it. A failed receipt check deliberately withholds the reference even when the bytes were saved.
- Messages check both window and origin, a new request UUID, app, action and workspace. The person, file, file ID and suggestions do not enter the URL. Accounts rechecks the client, origin, scopes and installation generation. A save review lasts 30 minutes, a sharing review ten. Changes to the installation, audience, target or content require review again. The transaction guards the reviewed folder state while publishing the upload. The normal R2 transfer, inspection, quota and audit paths apply.
- Test with `e2e/files/product-actions.mjs`. It runs the built SDK and two independent HTTPS origins in a local browser with synthetic identities. The directory fixture replaces installation lookup. Accounts registration and removal have a separate integration test.

## Fields on a connection

An installed app can annotate a selected file through its server-side `filesClient`. Both read and edit connections may hold these fields. This has no effect on the original file, its description, search results, version history or storage charge.

```ts
const { revision, versionId } = await client.selectionProperties(grant.id)
await client.setSelectionProperties(grant.id, {
  revision, versionId,
  fields: [
    { key: "record", value: "A251", visibility: "app" },
    { key: "Project", value: "Studio", visibility: "owner" }
  ]
})
const matches = await client.findSelectionProperties({
  grants: grantIds.slice(0, 16), key: "record", value: "A251"
})
```

The server derives the namespace from the app credential, workspace, active installation and individual selection. New grants start empty even for the same original. The person who made the connection can view fields marked `owner` in **Files settings → Connected apps → View app details**. Other viewers, managers and apps receive neither keys nor values. Keep secrets in the product’s own secret store.

Each replacement accepts up to 16 unique keys of at most 48 characters, values of up to 256 characters and a 4 KiB total serialized limit. Files counts UTF-8 bytes. The whole HTTP request, including the version and revision, must fit in 6 KiB. An oversized request returns 413. If the request fits but its fields exceed 4 KiB, validation returns 400. Send an empty list to clear them. A stale property revision or file version produces a conflict. Read again, review `previousVersion` and merge. The change feed identifies the affected selection without field values. Queries compare an exact case-sensitive key and value across up to 16 grant IDs already known to the app. They return only authorized matching IDs. Access is checked at every call. Revocation drops the fields and expiry cleanup removes them during the normal sweep.

## Link a record that lives in another app

Use **New → Add app shortcut** in the destination folder and paste the Admetos record URN or its `/l/` link on an Admetos host. The app can also link to the confirmation screen with `filesReferenceUrl(urn, workspace)`. Links offered from another product default to the person’s own location. In Files, app shortcuts appear under **From other apps** in the chosen folder, with a separate **Files settings → App shortcuts** list.

The provider must already have an active installation, an `objects` declaration on a registered HTTPS host and a current card in the Admetos Events graph. The Web worker uses the person’s existing `events:read` access to resolve the card and its audience. The Files service checks Accounts through `InstallationDirectory.fileTarget`. A person explicitly confirms the provider and host before leaving Files.

The D1 row stores a personal pointer and the current installation generation. It holds no provider content, title, URL or credential. Each list request resolves at most eight cards. No title or provider is returned for unreadable, deleted or disconnected records. Opening checks the user, provider, exact URL, event, title and installation again. A changed item needs a fresh review. External pages still enforce access on their own sites.

Removing a shortcut leaves the source untouched. Removing a folder removes its personal placements. Departure and workspace closure discard the relevant shortcuts. Disconnecting the product invalidates the pointer and clears the record identifier on the removal event. Providers must publish changes to their Events audience promptly. Access shown here reflects what the provider publishes to Events.

## Add a reviewed action to Open with

A tool can declare its purpose, the media types it accepts, its registered HTTPS page and an access mode (`read`, `edit` or `copy`). Add `drive:app` to the manifest and install it in the workspace. The app endpoint must be on a registered host, with no credentials, query string, template or fragment.

```json
{
  "fileActions": {
    "run": [{
      "id": "format", "label": "Format text",
      "purpose": "Format this note and save a revision",
      "types": ["text/plain"], "access": "edit",
      "url": "https://notes.example.test/format"
    }]
  }
}
```

For read and edit, Files renders the action and asks the user to confirm one or seven days of access. **Read** pins only the selected revision. **Edit** follows the latest version and requires saving against a base version. The viewer rechecks installation, authorization, declaration, type and version. It opens a separate tab without an opener. The original tab and folder stay in place. Reopening the same edit connection, or the same pinned version for a reader, uses the existing grant and preserves its original deadline. The user still confirms the app and purpose. Another version for a reader needs its own grant. Files checks the connection again when the preview regains focus. **View version** opens the earlier version if it is still available. **Stop this access** disconnects only that grant. **Files settings → Connected apps** lists the other connections, including ones whose tab closed unexpectedly.

In the registered page, call `takeFileAction()` from `@admetos/sdk/files` as early as possible. It returns the opaque selection ID from the fragment and removes it from the address bar. Pass this ID to the app backend under the signed-in product session. Treat it as untrusted input. Use `client.openAction` to verify this link. Take the person and team from the authenticated product session. Keep the expected action, exact registered URL and permission on the server. Apply the product’s own access controls before displaying any details. Avoid recording fragments or grants in analytics.

```ts
const { file } = await client.openAction(grantId, {
  person: session.admetosUserId,
  workspace: session.workspaceId,
  action: "format",
  url: "https://notes.example.test/format",
  access: "edit",
})
const original = await client.read({ ...file, tracking: "keep" })
const formatted = formatText(await original.text())
await client.upload({
  name: file.name,
  data: new Blob([formatted], { type: file.mediaType }),
  replace: file
})
```

The backend needs its own current workspace machine credential. A selection ID alone provides no access. Keep the opened revision with the draft in a server-side session. For longer edits, check the action and product session again on save. Keep the original base version for `replace`. If Files returns 409, preserve the unsaved text and let the author review the newer version. A new selection lookup must never silently rebase old edits. Save-back rejects a changed base version and a replacement with a different detected type. Removal, expiry and changing the reviewed tool declaration stop access. Files records the action ID in the connection audit row. Traditional `opens` declarations remain supported for products that use their existing permissions.

### When the response to a save is lost

`client.upload` uses the app token only to start the upload. Each part and the final request use a separate ticket at the configured API origin. Progress counts acknowledged bytes. Wait for the returned file before marking the save complete.

If a connection drops at completion, the SDK checks the same ticket once. A completed receipt must name a file, a version and the expected part count. Only then can the client request the metadata again. It checks the returned identity and byte count. A newer version or withdrawn permission can still prevent recovery.

If the result remains uncertain, refresh the destination before creating a new file. For an edited original, compare its current version with the base version kept in your session. For an inspection hold, follow [the recovery guide](../design/files-uploads.md#transfer-states). Cancellation after completion started cannot undo a committed version.

## Review a copy in a connected product

Set `"access": "copy"` on the `run` action when the product needs an independent attachment. Add `"managersOnly": true` to restrict delivery to workspace owners and admins. The declaration still needs `drive:app`. `apps/candor/admetos-app.json` includes a working **Prepare evidence** example. Register the revised manifest in Accounts before looking for the action in **Open with**.

The user reviews the product, purpose, destination, version and audience. **Send copy and open** creates one item in the product’s App files. The same confirmation can safely be retried. A changed revision, access path, account, session or installation requires a fresh review. The original stays open in Files. The attachment persists even if the user closes the new tab or disconnects the product. Subsequent edits on either side stay separate. No grant to the source is created.

Files appends a single `admetosCopy` query parameter to the registered HTTPS page. Use a server-rendered page with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. Keep the routing ID out of logs. On the product backend, use the authenticated member’s workspace to obtain the installed product’s `drive:app` token for Files. Read the subject from that same member session.

```ts
const receipt = new URL(request.url).searchParams.get("admetosCopy")
if (!receipt) throw new Error("Missing delivery")
const copy = await client.receivedCopy({
  receipt, action: "evidence", person: session.subject
})
const metadata = await client.metadata(copy.id)
if (metadata.file.versionId !== copy.versionId) throw new Error("The copy changed")
```

`POST /v1/received-files` resolves the receipt for 15 minutes. It checks the original installation and action, sender membership, workspace, app and current clean copy. A receipt alone cannot access a file. Require the product’s own permissions before displaying the draft. Review the downstream audience in a separate form and check the same version again on submission. Opening a URL must never publish or change a record. If the receipt expires, look for the existing attachment before making another copy.

## Start a template or form from Files

In `fileActions.create`, add `start` to an action to offer it under **New → Templates and forms**. Register exact HTTPS pages on the app's own approved origin. A plain template uses `"kind": "template"` and omits `responses`. A form declares both pages.

```json
{
  "id": "survey",
  "label": "Team survey",
  "type": "text/plain",
  "extensions": [".txt"],
  "maxBytes": 50000,
  "start": {
    "kind": "form",
    "purpose": "Create a survey and keep a copy of the questions in Files",
    "url": "https://notes.example.org/surveys/new",
    "responses": "https://notes.example.org/surveys/answers"
  }
}
```

The signed-in person chooses an action and reviews its origin. The new tab receives an opaque two-hour ticket in its fragment. Consume the fragment immediately. The folder, workspace and account stay in Files. Sign in through the product's usual authentication, then call the SDK from an explicit save action.

```ts
const template = takeFileTemplate()
if (template) {
  saveButton.onclick = async () => {
    const saved = await createInFiles({
      app: "notes", workspace, person, action: template.action,
      file: new File([questions], "Team survey.txt", {type: "text/plain"}),
      material: {kind: "template", ticket: template.ticket, responseId: surveyId},
    })
    if (saved) showResult(saved)
  }
}
```

Omit `responseId` for a plain template. For a form, supply a non-secret identifier of 1 to 96 ASCII letters, digits, underscores or hyphens. Files appends it as one segment to the declared response page. The product must authenticate and authorize every visit independently. An identifier cannot be a bearer secret. No completed responses enter Files through this mechanism. Only the creator sees the shortcut in **Details** while the installation and declaration still match. The user can change the suggested folder before approving. Publication consumes the ticket and records the origin in one transaction.

## Return an edited derivative

For a tool with `"access": "read"`, add `"creates": "clip"` to its `run` declaration and a matching ordinary `create` action. For example, a clip editor can request a pinned video, edit it in its own authorized environment and return an MP4 as a new file. Select the export type that matches the actual container. A product cannot use the reader to overwrite the original.

```ts
const saved = await createInFiles({
  app, workspace, person, action: "clip", file: exportedVideo,
  material: {kind: "derivative", grant: selection.grant.id, version: selection.file.versionId},
})
```

Use the selection returned by the product server after resolving `takeFileAction()` with `client.openAction` and its installed credential. Files verifies the app, action, person, source permission and pinned revision again before publication. A writable folder with a visible path can be suggested inside the consent screen. Readers of the derivative see the product attribution. They can follow the reference to the original version only while they independently qualify for it. Removing that version removes the reference.

## Keep product references current

A server with `drive:app` can read `client.changes(cursor)` for the current installation. The cursor starts at `"0"` and may advance through an empty page when old installations were skipped. Save the cursor exactly as returned. Process again while `more` is true. Raw events contain a grant ID and an ordered event number. No filenames, file identifiers or file contents travel in the event feed.

Use `refreshSelections` to resolve the current version of each distinct grant on the page. It checks the account and application even on empty pages. An old removal followed by a restore resolves to the **current** selection. Each page inspects at most 100 events and three distinct current grants. Up to 16 previously stored grants can also be checked per poll. Rotate through your active selections, since the granting member may lose permission without a change to the file.

```ts
import { startFileChanges, canApplyFileChanges } from "@admetos/sdk/files"

// The product owns this database. Scope the rows by workspace, app
// and installation. Clear them on removal or reinstallation.
const initial = startFileChanges({workspace, app})
const from = await store.getCheckpoint(installation) ?? initial
const check = await store.nextGrantsForReview(installation, 16)
const page = await client.refreshSelections(from, check)
await store.transaction(async tx => {
  const current = await tx.lockCheckpoint(installation) ?? initial
  if (!canApplyFileChanges(current, page)) return
  for (const update of page.updates) {
    if (update.kind === "removed") {
      await tx.forgetSelectionAndCachedData(installation, update.grant)
    } else {
      await tx.recordRevision(installation, update.grant, update.versionId, update.expiresAt)
    }
  }
  await tx.setCheckpoint(installation, page.next)
})
```

The storage methods in this example represent the product’s transaction API. A conditional write against the stored cursor and generation also works if a conflict rolls back that entire transaction. The generation advances on quiet polls too, so a late answer cannot replace a more recent permission check. If another worker consumed the page first, discard it and begin again at the stored checkpoint.

A failed request, malformed sequence, mismatched workspace or unavailable directory rejects the page. Leave the checkpoint in place and retry. Clear stale metadata on access loss. Treat every revision as a hint and resolve `client.selection(grant)` under current authority before displaying metadata. Read the exact selected version when publishing a snapshot. Avoid copying file data into a product cache.

The [integration checks](../../apps/drive/test/connections.test.ts) cover independent revisions, duplicate and out-of-order delivery, permission loss without an edit, recovery after a directory outage, pagination, replacement installations and the effect of 51 edits on a retained version.
