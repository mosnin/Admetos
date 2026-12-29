# Third-party notices

Software in this directory adapts work from the projects below. Each derived
file says so in one comment.

## yoji

Licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0). Its NOTICE file reads:

> Copyright 2026 Firecrawl. This product includes software developed at Firecrawl.

Derived files:

- `apps/accounts/src/ui.ts`
- `apps/accounts/public/assets/console.css`
- `apps/web/src/shell.tsx`
- `apps/web/src/components/group-list.tsx`
- `apps/web/src/components/page.tsx`
- `apps/web/src/styles/shell.css`
- `apps/web/src/styles.css`

## figma-squircle

MIT License, Copyright (c) 2021 Tien Pham. Bundled, unchanged, into
`apps/accounts/public/assets/squircles.js` (the squircle engine's path
generator).

## Inter

SIL Open Font License 1.1, Copyright (c) 2016 The Inter Project Authors
(https://github.com/rsms/inter). The variable Latin subset is bundled, unchanged,
as `apps/accounts/public/assets/fonts/inter-latin-opsz.woff2`; the licence text
is beside it in `Inter-LICENSE.txt`.

## Yjs

MIT License, Copyright (c) 2023 Kevin Jahns. Used unmodified as a dependency of
`packages/collab` (shared documents and conflict-free merging).

## Smooth UI

MIT License, Copyright (c) 2024 Eduardo Calvo
(https://github.com/educlopez/smoothui/blob/main/LICENSE). The agent face's
shader body, eyes and state contract are adapted from it.

Derived files:

- `apps/web/src/components/orb/orb.tsx`
- `apps/web/src/components/orb/ai-orb-face.tsx`
- `apps/web/src/components/orb/ai-core.tsx`

## Atrium

Licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0), from
https://github.com/mosnin/agentic-dataroom at commit `aec71af`. Its NOTICE
file reads:

> Atrium
> Copyright 2026 The Atrium Authors

Atrium's reservation of files under an `ee/` directory is not carried over; no
such files are used. Provenance, the similarity scan and what was rewritten
rather than adapted: `apps/candor/PROVENANCE.md`.

Derived files. This list is exact: it names every Candor file that starts with
the Atrium header and no other, checked both ways by
`apps/candor/test/provenance.test.ts`.

- `apps/candor/src/core/access.ts`
- `apps/candor/src/core/audit.ts`
- `apps/candor/src/core/changeset.ts`
- `apps/candor/src/core/crypto.ts`
- `apps/candor/src/core/expr.ts`
- `apps/candor/src/core/flows.ts`
- `apps/candor/src/core/theme.ts`
- `apps/candor/src/http.ts`
- `apps/candor/src/log.ts`
- `apps/candor/test/core.test.ts`
- `apps/candor/test/guardrails.test.ts`
- `apps/candor/test/security.test.ts`

This is the final set for the first release. Atrium's tool-call skeleton
(`apps/api/src/tools/execute.ts`) was not adapted: in Candor, Govern decides
agent calls and the platform's policy floor applies (`apps/candor/src/mcp.ts`,
written new).

## Optional Files object recognition

The optional private vision container downloads an unmodified [OpenCV Zoo YOLOX-S model](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox) at build time. The Dockerfile pins its source and SHA-256. The model is distributed under the [Apache License 2.0](apps/drive/vision/MODEL_LICENSE). The image includes the license. No weights or external test images are included in this source tree.

## Files archive reader

The Files preview worker contains a WebAssembly build of selected libarchive,
liblzma, bzip2 and zlib decoders, linked with the WASI runtime. The
[build instructions](apps/web/tools/file-archives/README.md) list the source
versions and verification steps. The app distributes the
[licences and required notices](apps/web/public/files-archive-notices.txt).

## Files saved email reader

The email reader uses [postal-mime](https://github.com/postalsys/postal-mime)
4.3.1 under the [MIT licence](apps/web/public/files-mail-license.txt).
A [local patch](patches/postal-mime@4.3.1.patch) combines the decoded MIME
parts directly from byte arrays so reading a message works in offline WebKit.
