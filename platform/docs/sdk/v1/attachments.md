# Attach a file

[Create an app](quickstart.md) · [Use an agent](residents.md) · [Recover an uncertain save](operations.md) · [Check the runs](verification.md)

A field inspector adds a photo to a report. An agent can check that the report has a clean attachment. The app controls who may see the photo. Drive owns the bytes. **Keep the exact file URN and version on the report.** A replacement must go through the product's own review.

Use `@admetos/sdk/attachments` on a trusted server. The client calls the existing Drive service. A tool may propose an attachment or read a checked description. Never give an agent the app secret, the upload record, an unrestricted file client, or an arbitrary destination. Treat extracted text as untrusted content.

## Give one installed product a file space

Declare `drive:app` on a confidential web product with its own app id. Have the operator register or update the product in Accounts. An admin in the workspace grants the scope to this installation. Configure the canonical Accounts issuer and Drive base URL at deployment. Bind the client to the immutable organization id. Keep OAuth credentials on the server.

A machine token has one audience `urn:admetos:app:drive`, one scope `drive:app` and one installing organization. Drive derives the app id from the token. It limits the app to its space in that organization. Your product still authorizes the report, its owner, allowed content, and purpose for every transfer and every release.

```ts
import { appToken } from "@admetos/sdk/auth";
import {
  ATTACHMENT_GRANT, attachmentSpace, type AttachmentOptions,
} from "@admetos/sdk/attachments";

type Config = {
  issuer: string;
  drive: string;
  clientId: string;
  clientSecret: string;
  appId: string;
  orgId: string;
  installation: NonNullable<AttachmentOptions["installation"]>;
  fetch?: typeof fetch;
};

export function filesFor(config: Config) {
  const { issuer, drive, clientId, clientSecret, appId, orgId, installation, fetch } = config;
  return attachmentSpace({
    appId, orgId, baseUrl: drive, installation, fetch,
    async token(signal) {
      const result = await appToken({
        issuer, clientId, clientSecret, org: orgId,
        resource: ATTACHMENT_GRANT.resource,
        scopes: [...ATTACHMENT_GRANT.scopes], signal, fetch,
      });
      return result.access_token;
    },
  });
}
```

Pass `installation.grant` containing the installation id and positive revision. In `installation.current(grant, signal)` compare both fields with an authoritative live read. Check that the current requester can still attach this source to this report. Close over that binding in the backend. Return true only on success. Check it before reading any source bytes too. If you omit the binding entirely, the client generates a private lifetime and cannot resume a reservation on a different instance.

The SDK calls the check before sending even a ticket request, again after obtaining a machine token and before returning a JSON result or opening a download. Cancellation and a change of permissions may race with a remote commit. Uninstall stops the next mint. Already issued machine tokens can last five minutes. A ticket can last 24 hours. Neither space ownership nor previously stored files turn over automatically on reinstall. Close the old workflow, reconcile its uploads and enforce retention explicitly.

## Save before the first part

Claim one transfer in the product before opening it. Persist the returned private record with the report id, operation id and identity of the immutable source. Protect it like a password. Restrict reads and writes to the workflow, encrypt it at rest and omit it from telemetry. Losing the opening reply can leave a quota reservation with no recoverable ticket. Keep that attempt uncertain and reconcile it with Drive operations before considering a new reservation.

```ts
import {
  prepareAttachment, type AttachmentReader, type AttachmentReservation,
  type AttachmentSource, type AttachmentSpace,
} from "@admetos/sdk/attachments";

export async function begin(
  files: AttachmentSpace, input: AttachmentReader | Uint8Array,
  save: (privateRecord: AttachmentReservation) => Promise<void>,
  signal?: AbortSignal,
) {
  const source = await prepareAttachment(input, signal);
  const record = await files.reserve({ name: "inspection.jpg" }, source, { signal });
  await save(record);
  return source;
}

export async function next(
  files: AttachmentSpace, record: AttachmentReservation,
  source: AttachmentSource, signal?: AbortSignal,
) {
  return files.advance(record, source, { maxParts: 4, signal });
}
```

Use the same prepared source for subsequent windows. Across a restart, check `inspect(record)` first. If data remains to send, call `prepareAttachment` again on the same immutable object. It reads every byte. A range reader needs the total byte count and `read(offset, length, signal)`. It must return exactly that many bytes, even at length zero. Changes on a subsequent read fail before the changed part is sent.

`advance` starts with status and sends only missing parts in order. Pick one to sixteen parts per call. The default is one. The last call attempts completion, checks the resulting ticket status and verifies metadata against the original request. Each operation has a 30-second default deadline. Pick a smaller window on a slow link. Keep a single durable driver per ticket. One client refuses a second change to a busy ticket and allows `maxTransfers` simultaneous changes across tickets, one by default, up to sixteen. A transport that ignores cancellation retains its place until it settles. Status reads stay available.

| Observation | What the host can do |
|---|---|
| `open` | Use the missing numbers and earlier expiry. Advance with the original input, or try `cancel(record)` and check what won. |
| Lost reply with a known record | Call `inspect`. A part or completion may already have committed. A refused status request leaves the result open to investigation. |
| `completing` | Wait for Drive to settle, then inspect with bounded backoff. Keep the ticket private. |
| `completed` | Verify product authority again. Attach only the exact clean, live version with a conditional write on the report. |
| `superseded` | The original version committed and a different version is now current. Require a new product decision. |
| `aborted` | Stop the workflow. Creating another upload is a separate decision. |

A completed ticket identifies the original version. A repeat completion can return the *latest* version of that file. The SDK consults the ticket independently. A matching checksum, a filename or an object at the same address cannot resolve that ambiguity. A completed version can still be blocked, pending or trashed.

## Serve the reviewed version

Select a reference from an authorized product row. On each request confirm the viewer, the current installation and the exact binding on that row. Cancel the stream on refusal or disconnect. Apply a size and media policy. For untrusted files use attachment disposition, a safe filename and `nosniff` on your own response.

```ts
import type { AttachmentSpace } from "@admetos/sdk/attachments";

export async function download(
  files: AttachmentSpace,
  ref: Readonly<{ urn: string; versionId: string }>,
  allowed: (urn: string, versionId: string) => Promise<boolean>,
  signal?: AbortSignal,
) {
  const { urn, versionId } = ref;
  if (!(await allowed(urn, versionId))) return null;
  const file = await files.read(urn, versionId, { signal });
  try {
    if (await allowed(urn, versionId)) return file.body;
    await file.body.cancel();
    return null;
  } catch (error) {
    await file.body.cancel().catch(() => {});
    throw error;
  }
}
```

`read` checks the current clean version and consumes a short-lived URL internally. The final content request carries no machine or upload bearer. Read the returned stream to the end or cancel it. Length mismatches and stalled reads fail. Bytes already consumed cannot be recalled. If the product must verify a complete object before release, stage it privately first.

For a trusted interactive uploader, `startUpload` deliberately returns a one-upload capability, optionally for replacement. Do not mix that path with a managed reservation. The host owns verification, authorization and reconciliation for that upload. `file(urn)` returns minimal current metadata. `remove(urn)` trashes the whole file. `forever: true` requests permanent deletion across versions. Neither operation has a version precondition. Keep deletion and replacement out of a stale cleanup job.

## Cost of recovering an upload

Drive uses 8 MiB parts, even for a one-byte tail. An empty file has one empty part. Maximum size is 5 GiB. The checksum is SHA-256 for a single part and SHA-256 of the ordered concatenation of the binary part digests for multiple parts. The prepared handle keeps at most 20,480 bytes of digests. Its range reader, runtime, hashing, transport and buffers consume additional memory.

The [installed trials](evidence/attachment-node22.json) used generated files. This table charges one reservation per case and one full preparation pass of 5 GiB per source. The service starts the advance with the indicated parts already present. Every operation opens a new client against the saved ticket, with a limit of sixteen parts. Bytes in the middle column exclude the separate source read. Requests include reservation, status, parts, completion and metadata. They exclude token minting.

| Parts already on Drive | Further file bytes | Requests | Permission checks |
|---|---:|---:|---:|
| None | 5 GiB | 684 | 1,370 |
| All except the first or last | 8 MiB | 6 | 14 |
| Odd numbers | 2.5 GiB | 344 | 690 |
| All | 0 | 5 | 12 |

If your source lives in a different region, the verification pass can outweigh the saving on a resume. Reuse the prepared handle within the authorized lifetime. The client sends one part at a time. The maximum setting limits work per call and changes the number of status reads. It does not add parallel sends within a ticket.

## Run the examples offline

From the [kit](kit.md) with Field Notes installed, run the commands below. The first compiles the three examples above and executes them against local test endpoints. The second exercises real request bodies with a counting service. The third independently replays those sizes and checksums.

```sh
node checks/sdk-attachment-guide.mjs field-notes
node checks/sdk-attachment-check.mjs field-notes > transfer.json
python3 -IBS checks/sdk-attachment-evidence.py transfer.json
```

Add `--maximum` to the Node check after the project directory to exercise the entire range. This generates and hashes multiple GiB in memory-sized pieces and needs no Drive account. With no file argument the Python check audits the archived Node 22 and 24 trials including the maximum. See [verification](verification.md) for the separate service exercises, their costs and boundaries.
