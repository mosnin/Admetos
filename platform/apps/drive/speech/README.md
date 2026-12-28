# Private caption drafts

Configure this optional service to enable **Captions → Generate captions** in Admetos Files. Without it, people can import, correct, search and export WebVTT captions. Media never gets sent for transcription by default. An editor checks that they have permission and chooses a spoken language for each request. After generation the editor can correct, save or discard the timings and words. Saved captions use the same access and deletion checks as imported tracks. No draft is persisted by this processor.

## Boundaries

Supported audio and video must be at most four minutes and 128 MiB, with a supported audio stream. The processor supports 17 language choices. Each run has a 68-second inference timeout in addition to input, media decoding and resource limits. Runtime and accuracy depend on inputs and the target container.

The Files service accepts at most six requests per signed-in user per UTC hour. Only current, clean, eligible recordings in the user's active workspace can be sent. Files checks permission and the exact revision before reading the media and again before returning a draft. A workspace rule blocking download or copy prevents processing. The audit records the actor, version, chosen language and time. The transcript is excluded from the audit.

The internal service binding sends media bytes, size, type and language. Each production job runs in a new unprivileged container with internet access disabled and no account secrets, database or object store bindings. The container decodes the first audio stream, rejects silent or over-length inputs and emits bounded JSON. Temporary files are deleted after processing. Closing the panel discards the draft while an in-flight job may finish. The outer Worker destroys the container on completion or timeout.

The model can mishear speech, omit words or invent a phrase. Verify names, numbers, pauses and boundaries before publishing. Quality varies by language and noise level. An imported WebVTT file remains the alternative for longer recordings and professional captions.

## Configure

Run from `platform`. Review Cloudflare Container capacity, regional processing terms and costs before enabling. Build the private service with `pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config speech/wrangler.toml`. The separate service uses the processor’s one-job Durable Object wrapper. It has no public route. Configure `FILES_SPEECH_SERVICE` to its service name and use a separate `FILES_PREVIEW_SPEECH_SERVICE` for preview deployments.

The image pins whisper.cpp 1.8.3 and the multilingual Whisper Base Q5_1 model using SHA-256 checksums at build time. Both MIT notices are in the image. See [whisper.cpp](https://github.com/ggml-org/whisper.cpp), the [Whisper model card](https://github.com/openai/whisper/blob/main/model-card.md), and the [converted models](https://huggingface.co/ggerganov/whisper.cpp). Debian supplies FFmpeg and Python.

## Local verification

Use the renderer’s [isolated fixture instructions](../processor/README.md). On its internal network start an additional container, then use `--speech` when generating the local store configuration. Use only synthetic data. FFmpeg with flite or espeak-ng supplies the spoken fixture.

~~~sh
docker build -t admetos-files-local-speech:verification apps/drive/speech
docker run --rm --name admetos-local-speech-tests --network admetos-processor-tests \
  --cap-drop ALL --security-opt=no-new-privileges --memory=1250m --pids-limit=72 \
  -d admetos-files-local-speech:verification
node e2e/files/processor-config.mjs "$work/store.toml" --speech
bash e2e/files/speech-fixture.sh "$work/office"
# Start the local Workers and relay as described in the renderer instructions.
FILES_OFFICE_DIR="$work/office" node e2e/files/speech.mjs
docker stop admetos-local-speech-tests
~~~
