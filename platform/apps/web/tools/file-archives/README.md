# Files archive reader

The web build includes the checked-in [packed.wasm](../../src/pages/files/packed.wasm) as a data URL inside the archive worker. No tools, downloads or remote CDNs are needed to build the app from this checkout beyond the usual workspace dependencies. The module is compiled from [reader.c](reader.c) and the source archives pinned by [build.sh](build.sh). The web app ships the [third-party notices](../../public/files-archive-notices.txt) at `/files-archive-notices.txt`.

## Verify the binary

Use Linux x86_64, Bash 5, GNU coreutils, make, tar with gzip and xz, curl with HTTPS, and the standard tools for a configure script. Allow about a gigabyte of temporary space. From `platform`, run

```bash
apps/web/tools/file-archives/build.sh
```

Each input is checked against its pinned SHA-256 before unpacking. The script compiles in a fresh temporary directory, prints the binary digest and compares the result byte for byte. To work offline, set `FILES_ARCHIVE_INPUTS` to an absolute directory containing the five compressed inputs under their original filenames. To write a candidate for review, pass a destination path such as `/tmp/candidate.wasm` as the sole argument.

## What runs

- WASI SDK 27 builds a reactor from the selected libarchive 3.8.12 sources and local decoders for liblzma 5.8.5, bzip2 1.0.8 and zlib 1.4. Only the requested 7Z, RAR4, RAR5 or raw XZ or bzip2 reader is enabled for a given call. Compressed TAR streams then pass through the same TAR indexer as ordinary TAR. ZIP and gzip use separate paths.
- [packed.worker.ts](../../src/pages/files/packed.worker.ts) compiles the shipped module in a dedicated worker. The production route permits WebAssembly compilation there and forbids network connections. Every read gets a fresh instance. Host stubs return an empty environment, reject descriptor operations and trap on exit. There are no filesystem handles, passphrases or external helper programs.
- The linker caps linear memory at 128 MiB, including a 1 MiB stack. The reader limits compressed input to 24 MiB, expanded data to 64 MiB, paths to 4 MiB combined and entries to 10,000. The browser independently checks the output budgets, names and offsets. Each worker request has a 15 second timeout. See [the preview limits](../../../../docs/specs/files.md#inspect-7z-rar-xz-and-bzip2) for member and nesting limits.
- The reader exposes data in memory. It never creates a filesystem tree. Extraction uses the regular Files access checks and upload review. A symbolic link, hard link or special file cannot be extracted. Passwords, split archives and unsupported formats may require an external app.

## Update and test

Review upstream releases, security advisories, checksums, source selection and licences before changing the pinned inputs. Update the notices for all included sources and runtime components. Rebuild twice in clean directories and compare the two binaries. Review imports, exports and memory limits before copying the candidate into the app and updating the digest in [packed.test.ts](../../test/packed.test.ts).

```bash
pnpm --filter @admetos/web exec vitest run test/packed.test.ts test/tar.test.ts test/files-readers.test.ts
```

The [samples](../../test/packed-samples.json) are synthetic. They include an LZMA2 7Z, stored RAR4 and RAR5 records, a marked protected entry with no payload, XZ, bzip2 and TAR streams. The [browser test](../../../../e2e/files/packed.mjs) runs in the local [Files suite](../../../../docs/testing/files.md) against a built app with loopback Workers, D1 and R2. It also checks the deployed worker policy, private extraction, revoked access and offline reading.
