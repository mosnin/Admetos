# Optional private object detection

In Files, select **Ask about this file**, choose **Find objects** if both processors are enabled, and check one image or video. Try “Where is the truck?”, “When does the bicycle appear?” or “How many dogs are visible?” **Highlights** gives a selection without a question. The check is off by default. Each submission needs fresh consent.

## What the results mean

- The detector covers 79 common object categories. Each result cites an exact file revision, a normalized region and, for video, a sample time. Results show up to four matching regions. A detector score is a ranking signal. Review the original before acting.
- An answer can miss a subject, mistake the category or mark the wrong place. Counts are matching regions in one frame. A single object can appear in multiple samples. Color queries use a coarse majority of pixels in the center of a box. Background pixels can affect the result. No result establishes absence.
- PNG, JPEG and WebP are limited to 24 MiB and 50 million pixels. Only the first image is read. MP4, QuickTime, WebM, AVI and Matroska are limited to 128 MiB, 4096 × 3072 pixels in total and four minutes. At most eight frames are sampled. Playback depends on browser codec support. The reader checks at most 16 detections per frame.
- Only a signed-in person with current Files access and permission to download and copy can request this operation. Verification runs again after the analysis. The selected revision, workspace and actor must match. A change of processor resets the selection.
- The private request contains the original bytes, including embedded metadata, type and size. The question, file name, R2 key, account identifiers and credentials stay out of the request headers. This operator returns only numeric categories, scores, color indices, frame times and regions. The person category is discarded. There is no face recognition. Output is checked before display. Results are transient. They do not enter search, event bodies, shared history or agent memory. Audit records retain the request event, actor, file, version and media kind.
- Visible text uses the [separate OCR service](../processor/README.md). These operations share a limit of 12 requests per person per hour. Files charges no per-question fee. Budget for R2 reads, transfer, container starts, memory, CPU and temporary disk.

## Operator steps

Use a private Worker named separately for each environment. Keep workers.dev, preview URLs, public routes, logs of bodies and outbound container internet access disabled. The Worker has one container binding. It creates a fresh container for one job and destroys it at completion. The runner uses a non-root process, a temporary directory, bounded decoders and time and resource limits. Review regional processing, model terms, codec support, base image and patches before enabling the binding. No model, font or codec download occurs during a user request.

The image build fetches the unmodified [OpenCV Zoo YOLOX-S model](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox) at a pinned revision and checks its SHA-256. The [Apache 2.0 license](MODEL_LICENSE) ships with the image. The repository contains no weights.

From `platform` run `pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config vision/wrangler.toml`. After a separate private deployment and review, give the Files config generator and health command the matching `FILES_VISION_SERVICE` or `FILES_PREVIEW_VISION_SERVICE`. Use distinct services for each environment. Leave the binding absent to disable the feature. User files stay in the original private bucket. There is no migration or backfill.

Before release exercise an approved still, timed clip, unsupported input, permission change during processing and service outage on the intended runtime. Confirm request deadlines, limits, placement, logs, billing and isolation with the provider. Local tests cannot establish those properties in production.

## Repeatable browser test

Start with the [processor verification setup](../processor/README.md#optional-local-conversion-test). Before starting its local Worker, use the following steps from `platform` in the same shell. Supply the OpenCV Extra `testdata/dnn/dog416.png` test fixture as `DOG_FIXTURE`. The script checks its hash. Only use non-personal test images. The relay reuses a local container on an internal Docker network.

~~~sh
bash e2e/files/vision-fixtures.sh "$DOG_FIXTURE" "$work/scenes"
docker build --tag admetos-files-local-vision:verification apps/drive/vision
docker run --rm --name admetos-local-vision-tests --network admetos-processor-tests \
  --cap-drop ALL --security-opt=no-new-privileges --read-only \
  --tmpfs /tmp:size=256m,mode=1777 --memory=2000m --pids-limit=120 \
  -d admetos-files-local-vision:verification
node e2e/files/processor-config.mjs "$work/store.toml" --vision
~~~

With the relay and local Workers running, use the browser checks below. Stop the vision container before removing the test network.

~~~sh
for engine in chromium firefox webkit; do
  FILES_ENGINE="$engine" FILES_VISION_DIR="$work/scenes" node e2e/files/objects.mjs
done
FILES_OFFICE_DIR="$work/office" node e2e/files/visual.mjs
docker stop admetos-local-vision-tests
~~~
