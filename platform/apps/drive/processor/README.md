# Private page layout, photo previews and video conversion

Files can run a separate converter behind a Worker service binding. The converter has no public routes, R2 keys, account secrets or client-provided URLs. For each job, a fresh container with internet access disabled receives the bytes and a format hint. The Worker destroys it when the response finishes. The non-root process uses a temporary profile with macros disabled. It rejects common active Office package parts, caps input, output, parser work and running time, and discards temporary files. Conversion is still untrusted parsing. Keep the base image, fonts, rendering engines and platform isolation up to date. Run staging tests after each refresh.

The binding is optional. The simplified reader remains available without it. Opening supported Word and slide formats starts page conversion when enabled. Workbooks start on the worksheet grid. Select **Page layout** to see the calculated print view. The file's **Download** always returns original bytes. **Export PDF** exports a separate rendition that may have different fonts, pagination and calculated results. It omits editable fields, formulas, macros and slide animations.

- DOCX, XLSX, PPTX, OpenDocument, legacy DOC/XLS/PPT and RTF inputs are capped at 24 MiB. Modern packages containing active controls or embedded objects can be rejected. Password-protected files are unsupported.
- Enabling the renderer also enables background WebP covers on eligible new files up to 20 MiB. The processor accepts a closed set of Office, PDF, raster and video types. It returns one metadata-free image up to 512 pixels and 512 KiB. Existing clean files are considered four at a time by the storage sweep. Identical stored objects share a cover. Each read checks the current revision and access, and the cover goes with its stored object. Budget separately for background conversion. The grid can fall back to the type, an excerpt or an authorized browser preview if a cover is unavailable.
- For HEIC, AVIF and TIFF images, the signed-in reader tries the browser decoder first. On failure, the private service can make a single WebP preview from an eligible original up to 24 MiB and 50 megapixels. The longest side is capped at 4,096 pixels. The output cannot exceed 8 MiB. Both thumbnail and photo jobs reject tiled HEIF groups to avoid presenting one tile as the whole picture. TIFF previews show the first page only. Nothing is written back to the source. The WebP carries no original metadata.
- PSD previews always use the private renderer. It reads only the RGB channels of the saved composite from an 8-bit or 16-bit PSD, up to 24 MiB and 32 megapixels. It skips resources and layers, decodes raw, PackBits or ZIP rows under a separate time and file limit, then passes only the flattened pixels to the WebP encoder. Alpha channels and color profiles are ignored. PSB, CMYK, spot colors, 32-bit designs and files without a usable composite need a design app.
- For supported videos up to 128 MiB and four minutes, the player offers **Original**, **Auto**, **Up to 480p** and **Up to 240p**. The private service prepares each H.264/AAC MP4 on demand, including for portrait and lower-resolution sources. The profiles fit within 854 × 480 and 426 × 240 respectively. Budget for two separate cached results per source. Test codec support in the intended browsers.
- For a browser that cannot decode the original, **Play as MP4** requests the 480p profile. The processor checks the file signature and allows only the corresponding local media format in FFprobe and FFmpeg. Supported inputs include AVI, Matroska, WebM, Ogg, MP4 and QuickTime. Codecs, damaged streams, size, duration and output limits can still prevent playback.
- The renderer caps one result at 24 MiB and its private R2 cache at 256 MiB or 200 results per workspace. Results expire after six hours. Deleting a revision schedules cleanup through the existing durable object-deletion queue. This cache is operator overhead like thumbnails. It does not increase user quota. Plan for compute, R2 operations and temporary storage.
- Text recognition is optional and starts on demand. With the OCR binding, a signed-in workspace editor can choose **Details → Recognize text**, review the selected version and confirm. A manager can enable it for new uploads under **Files settings → Text recognition**. Turning this off prevents new automatic jobs. It leaves existing search results in place.
- English Tesseract checks for page orientation in supported PNG, JPEG, BMP, TIFF and WebP images and the first eight pages of PDFs. Each source can be up to 20 MiB. Native PDF text takes precedence on each page. An empty cover page still counts as page one. Recognition uses the existing workspace preview, including any identical copies, under each file's access rules. It never rewrites the source. Check Details for progress or retry if the scan had no readable words.
- **Ask about this file → Check visible text once** offers a separate, optional `/visual` operation on the OCR binding. One explicitly chosen source per request. Support includes PNG, JPEG and WebP up to 24 MiB and MP4, QuickTime, WebM, AVI and Matroska up to 128 MiB and four minutes. Tesseract recognizes visible English words on the image or up to six evenly sampled frames. The processor receives only the source bytes, type and size. It returns normalized rectangles, sample times and recognized words. Results disappear on leaving the view and are never added to the index. Existing searchable image text is independent of this step. The viewer links to the approved version and the particular region. This is approximate recognition with partial coverage. It cannot infer unspoken actions or identify subjects.
- Budget for up to 12 on-demand checks per person per hour. The user pays no per-query fee. The operator covers transient processing. The audit event records the request, revision and type without quotes, coordinates or questions. Access and delivery restrictions apply again at response time. Use the processor and storage builds together.
- **New → Scan document** accepts up to eight photos and creates a PDF up to 12 MiB. Cropping and page ordering run locally. With OCR enabled the signed-in caller can send that PDF for recognition. The converter rasterizes each page and rebuilds a PDF with an English text layer. It returns the result to the caller without storing the source. Saving then follows the normal upload path. Verify recognized text before relying on it. The optional OCR binding must implement both `/text` and `/searchable` for this mode.
- An antivirus scanner is a separate required production service. Never configure this renderer for FILES_SCANNER. It provides no malware verdict.

## Configuration

Run from platform. Use separate worker names, DO namespaces and environments for staging and production. Review Cloudflare Containers availability, instance and region requirements, licensing for codecs and fonts, data processing policies, and compute budget before enabling a binding. Keep all public routes and workers.dev disabled.

~~~sh
pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config processor/wrangler.toml
~~~

Configure the private service name in FILES_RENDERER_SERVICE, and FILES_OCR_SERVICE if OCR is desired. The generated preview config reads FILES_PREVIEW_RENDERER_SERVICE and FILES_PREVIEW_OCR_SERVICE. Apply Files D1 migrations before enabling new client builds. The local dry run only checks bundling and container image construction. An actual private deployment and end-to-end staging check are required for production readiness.

## Optional local conversion test

Use a dedicated temporary directory. The independent relay permits testing Docker even on developer hosts where the Wrangler container egress proxy is unavailable. It validates the Files pipeline and the actual converter. It does not validate Cloudflare's container runtime. Use only the synthetic test inputs. This test reuses one isolated Docker container for several requests.

~~~sh
work=$(mktemp -d)
python3 e2e/files/office-fixtures.py "$work/office"
docker build --tag admetos-files-local-processor:verification apps/drive/processor
docker network create --internal admetos-processor-tests
docker run --rm --name admetos-local-processor-tests --network admetos-processor-tests \
  --cap-drop ALL --security-opt=no-new-privileges --memory=1700m --pids-limit=120 \
  -d admetos-files-local-processor:verification
node e2e/files/render-bridge.mjs &
relay=$!
node e2e/files/processor-config.mjs "$work/store.toml"
pnpm --filter @admetos/web build
pnpm --filter @admetos/drive exec wrangler d1 migrations apply DB --local --config "$work/store.toml" --persist-to "$work/state"
pnpm --filter @admetos/drive exec wrangler d1 migrations apply COLLAB_DB --local --config ../../e2e/files/collab.toml --persist-to "$work/state"
pnpm --filter @admetos/drive exec wrangler dev --local --ip 127.0.0.1 --port 8794 --config ../../e2e/files/web.toml --config "$work/store.toml" --config ../../e2e/files/collab.toml --persist-to "$work/state" --show-interactive-dev-session=false &
runtime=$!
curl --fail --retry 20 --retry-connrefused --retry-delay 1 http://127.0.0.1:8794/api/test-only/ready
FILES_OFFICE_DIR="$work/office" node e2e/files/conversion.mjs
FILES_OFFICE_DIR="$work/office" node e2e/files/quality.mjs
node e2e/files/video-compatibility.mjs
FILES_OFFICE_DIR="$work/office" node e2e/files/covers.mjs

# The composite tests use only Python's standard library
python3 e2e/files/check-psd.py
# Optional fallback test with Pillow and pillow-heif in the local fixture environment
python3 e2e/files/photo-fixtures.py "$work/office"
FILES_TEST_PHOTOS=1 FILES_OFFICE_DIR="$work/office" node e2e/files/covers.mjs
FILES_OFFICE_DIR="$work/office" node e2e/files/photo-decoder.mjs
FILES_OFFICE_DIR="$work/office" node e2e/files/workbook.mjs
python3 e2e/files/check-workbook.py "$work/office"
FILES_OFFICE_DIR="$work/office" node e2e/files/writer.mjs
python3 e2e/files/check-writer.py "$work/office"
FILES_OFFICE_DIR="$work/office" node e2e/files/deck.mjs
python3 e2e/files/check-deck.py "$work/office"
FILES_CHECK_OCR=1 FILES_OFFICE_DIR="$work/office" node e2e/files/capture.mjs
FILES_OFFICE_DIR="$work/office" node e2e/files/visual.mjs
python3 e2e/files/ocr-fixtures.py "$work/ocr"
FILES_OCR_DIR="$work/ocr" node e2e/files/recognition.mjs
kill "$runtime" "$relay"
docker stop admetos-local-processor-tests
docker network rm admetos-processor-tests
~~~

The fixture generator needs python-docx, python-pptx, Pillow, openpyxl, reportlab, DejaVu Sans and FFmpeg. The test uses Chromium. Keep the relay and test identities local. The test checks source identity, denied reads from another member, slide navigation, PDF export, workbook recalculation and chart layout, manual and automatic quality changes, slow reads, scene seeking and OCR search. Repeat `quality.mjs` with `FILES_ENGINE=firefox` and `FILES_ENGINE=webkit` on hosts with H.264 playback support.
