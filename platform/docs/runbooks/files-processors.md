# Private Files processors

Each processor runs as a private Worker service in the Admetos deployment. The Files Worker sends the authorized source stream to the appropriate binding. The processor has no account credentials, bucket access, database access, public hostname or recipient address. All container requests run with internet access disabled. Review any alternative provider against those requirements. Verify the Worker routes and operational logs in the target account.

| Job | Private service variable | Bundled production template | Setup |
| --- | --- | --- | --- |
| Upload inspection | `FILES_SCANNER_SERVICE` | `admetos-files-scanner-v2` | [ClamAV](../../apps/drive/scanner/README.md) |
| Rendering and OCR | `FILES_RENDERER_SERVICE` and/or `FILES_OCR_SERVICE` | `admetos-files-renderer-v2` | [Converter](../../apps/drive/processor/README.md) |
| Draft captions | `FILES_SPEECH_SERVICE` | `admetos-files-transcriber-v2` | [Transcriber](../../apps/drive/speech/README.md) |
| Object detection | `FILES_VISION_SERVICE` | `admetos-files-vision` | [Detector](../../apps/drive/vision/README.md) |

Use `FILES_PREVIEW_` in place of `FILES_` with distinct service names and separate namespaces in preview. The scanner is required by the production release check. Other features are optional. The same rendering service can supply OCR. Keep scanning and email delivery isolated from each other and from content processing.

## Scheduling and cost

The templates use Cloudflare's `durable_object` scheduling policy. A private service admits up to five jobs at a time through its own SQLite Durable Object. It keeps only random slot ids and their expiry times. Every job has its own Durable Object id, runtime-selected pinned image from the current deployment and `standard-2` container. The start options disable internet access. There is a 98 second request deadline, a 115 second idle timeout and a five minute lease in case termination cannot be confirmed. Normal completion returns the slot after destroying the container. A busy or unavailable processor can return 503. An unavailable inspection never marks an upload clean.

Estimate cost from actual starts, durations, memory, CPU, transfer, object reads, build frequency and temporary storage. Service capacity is separate from each member’s file quota. Check account-wide container capacity and regional processing before launch. Record saturation, inspection holds and conversion failures without logging file data, questions or output. Test a batch larger than five simultaneously in staging and confirm the extra work is handled safely.

## Deploying or replacing an older processor

1. Build the required image from its reviewed directory. Validate the base image, dependencies, model checksums, license and signature freshness as applicable. Follow each service’s test guide.
2. From `platform`, check the relevant private Worker with `pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config vision/wrangler.toml`. Substitute `scanner`, `processor` or `speech` as applicable. Confirm that both the job and capacity bindings are present.
3. An existing container application cannot switch scheduling policies in place. Use a fresh private application, class and namespace. The replacement names in the table keep older experimental deployments available for rollback. Follow the [Cloudflare migration guide](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/). These processors are transient. They have no document store to transfer.
4. Deploy the reviewed private replacement in an approved environment. Verify the image, service access, lack of public routes and isolated execution there. Point the staging Files binding at the tested replacement. Check normal, revoked, malformed, timed-out and over-capacity requests with synthetic files. Repeat the [Files release checks](files.md) in the intended environment.
5. For rollback, restore the previous approved service name and rerun the health check. If no safe scanner is available, keep intake quarantined. Retire obsolete deployments only after draining active jobs and approving the change. Keep the Files R2 bucket, D1 metadata and user files intact.
