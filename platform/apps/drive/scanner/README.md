# Private upload inspection

Files can use this private Cloudflare Worker with a dedicated Cloudflare Container or a service implementing the same contract. Each production job runs in a fresh, non-root container with outbound internet disabled. A single user file enters by stream without a filename, tenant ID, user ID, storage keys or callbacks. The worker destroys the container after returning the verdict. The test relay reuses one container locally with synthetic input only.

## Limits and operations

- The service accepts a single POST to `/scan` with `application/octet-stream` and `x-files-length`. The engine checks the exact length. A clean response includes the byte count. A zero-length object is checked for emptiness directly at the storage boundary. Executable headers are refused before dispatch.
- The reference engine accepts up to 512 MiB, a 1.5 GiB scan budget and 20 levels of archive recursion. It blocks encrypted archives and documents and positive detections, including reported limit violations. Some formats may be opaque to any signature-based engine. Treat a clean verdict as risk reduction. Always keep safe previews and access checks enabled.
- In production `FILES_REQUIRE_SCANNER=1` prevents publishing new content when inspection is unavailable. A public upload can stay pending until a manager retries, discards it or cleanup expires it. A failed replacement preserves the old version. No rejected content should appear in search, preview, a connected app or a signed read.
- When a new resumable browser upload reaches a managed scanner outage, its original uploader can authorize another full inspection from **Storage → Unfinished uploads**. This keeps the same sealed object and reservation, with no automatic release or downgrade. Inspection requires a fresh destination review and current access. The initial retry interval is 15 seconds, doubling after each failure. There are five manual retries per upload, at most 60 retries per person per hour. The original 24-hour expiry still applies. Blocked files are removed. Direct API, replacement, check-in, encrypted, sync, and linked product flows retain their own failure handling.
- Use a paid container environment with adequate RAM, writable temporary space and CPU. The scanner gets 72 seconds of process time within a 98 second worker deadline. The default pool has five slots. Measure cold starts, concurrent uploads, actual service limits and costs on the intended account. If needed, lower `FILES_SCAN_LIMIT_MIB` before rollout. Do not scale by silently skipping bytes.
- Use separate names, container namespaces and permissions for preview and production. Keep all public routes disabled. Never configure a converter as a scanner.

## Signature maintenance and release

The published image contains a point-in-time definitions database. The scanner accepts official definitions and refuses databases older than three days. It cannot fetch updates during a job. Refresh the base and rebuild daily in a trusted release environment with current verified ClamAV definitions. If the upstream image lags, run FreshClam with a trusted certificate store in an isolated build stage and copy the signed database into a private release image. Do not relax TLS, signature or freshness checks. Keep the last healthy image available, monitor the age and clean-file probe, and stop publishing if there is no healthy image. Refresh engine patches, validate licensing and review the organization's data-handling requirements.

From the platform directory, check the Worker bundle and container build.

~~~sh
pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config scanner/wrangler.toml
docker build --pull -t admetos-files-local-scanner:verification apps/drive/scanner
docker run --rm --network none --entrypoint sh admetos-files-local-scanner:verification \
  -c 'echo synthetic > /tmp/test && clamscan --official-db-only=yes --fail-if-cvd-older-than=3 /tmp/test'
~~~

After successful staging, bind `FILES_SCANNER_SERVICE=admetos-files-scanner-v2` when generating the production Files config. Use `FILES_PREVIEW_SCANNER_SERVICE` for preview. The generated limits default to 512 MiB. Only set a higher value for another engine that is proven to inspect every byte through the actual production transport. The storage protocol ceiling is 5 GiB.

## Local pipeline test

Use a fresh directory and synthetic fixtures. Start the relay and local store with the following commands. Apply the same DB and COLLAB_DB migrations and launch the same three local Workers as in the [converter test](../processor/README.md), using this store config instead of the converter config.

~~~sh
work=$(mktemp -d)
docker run --rm --name admetos-local-scanner-tests --network none --cap-drop ALL \
  --security-opt=no-new-privileges --read-only --tmpfs /tmp:rw,noexec,nosuid,size=800m \
  --memory=2400m --pids-limit=80 -d admetos-files-local-scanner:verification
node e2e/files/scanner-bridge.mjs &
relay=$!
node e2e/files/processor-config.mjs "$work/store.toml" --scanner
~~~

To test an interrupted managed check, stop the relay and keep the three local Workers running. Run `node e2e/files/inspection-retry.mjs`. It temporarily binds port 8797 on loopback and issues synthetic verdicts only for the three exact generated files. It checks cross-session recovery, a multipart file, cancellation, a blocked result, a successful full read and quota release. This tests the retry protocol. It does not run ClamAV. Restart the scanner relay for the following checks.

With fresh definitions, run `node e2e/files/scanner.mjs`. It checks a real anonymous upload, managed inspection, a harmless encrypted ZIP, unchanged original content and released reservations. For the unavailable-engine case, stop the scanner container or use an expired image and run `FILES_EXPECT_UNAVAILABLE=1 node e2e/files/scanner.mjs`. It verifies quarantine privacy, no publication and discard. Stop the local Workers, the relay and the test container afterwards. A local Docker relay does not validate Cloudflare's egress proxy, production service limits or live signature refresh.
