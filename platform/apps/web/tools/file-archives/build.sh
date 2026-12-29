#!/usr/bin/env bash
# Rebuild the static browser decoder in a temporary directory on Linux x86_64.
# ./build.sh compares with the checked-in module. ./build.sh NEW_PATH writes
# a candidate instead. Set FILES_ARCHIVE_INPUTS for a pre-downloaded cache.
set -euo pipefail
if (( $# > 1 )); then echo "Usage: $0 [candidate.wasm]" >&2; exit 2; fi
src=$(cd "$(dirname "$0")" && pwd)
candidate=
if [[ $# -eq 1 ]]; then candidate=$(realpath -m "$1"); fi
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
cp "$src/reader.c" "$temp"
cd "$temp"
downloadArchiveSource() {
  local file=${1##*/}
  if [[ -n "${FILES_ARCHIVE_INPUTS:-}" ]]; then
    cp "$FILES_ARCHIVE_INPUTS/$file" "$file"
  else
    curl --proto '=https' --location --fail --silent --show-error --retry 2 --max-time 300 -o "$file" "$1"
  fi
  printf '%s  %s\n' "$2" "$file" | sha256sum -c -
  tar -xf "$file" --no-same-owner --no-same-permissions
}
downloadArchiveSource https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-27/wasi-sdk-27.0-x86_64-linux.tar.gz b7d4d944c88503e4f21d84af07ac293e3440b1b6210bfd7fe78e0afd92c23bc2
downloadArchiveSource https://libarchive.org/downloads/libarchive-3.8.12.tar.xz eee4c0cd98fd69ca77fa1d8aaca8fc5ecbb93551f3f577ab4fa81cee86faa950
downloadArchiveSource https://github.com/tukaani-project/xz/releases/download/v5.8.5/xz-5.8.5.tar.xz 753b33d20371fc0765e202763ef7771000b255fcb0b73951cf8c2baa86be47d2
downloadArchiveSource https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz ab5a03176ee106d3f0fa90e381da478ddae405918153cca248e682cd0c4a2269
downloadArchiveSource https://zlib.net/fossils/zlib-1.4.tar.gz 02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584

export LC_ALL=C SOURCE_DATE_EPOCH=0 TZ=UTC
here=$PWD
sdk=$here/wasi-sdk-27.0-x86_64-linux
prefix=$here/prefix
mkdir -p "$prefix/include" "$prefix/lib"
export PATH=$sdk/bin:$PATH CC=clang AR=llvm-ar RANLIB=llvm-ranlib NM=llvm-nm STRIP=llvm-strip
export CFLAGS="-Oz -ffunction-sections -fdata-sections -fvisibility=hidden -DNDEBUG -fno-ident -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_SIGNAL -ffile-prefix-map=$here=."
export CPPFLAGS="-I$prefix/include"
export LDFLAGS="-L$prefix/lib"
export PKG_CONFIG_LIBDIR=$prefix/lib/pkgconfig PKG_CONFIG_PATH=$prefix/lib/pkgconfig

(
 cd zlib-1.4
 $CC $CFLAGS -c adler32.c crc32.c inflate.c inftrees.c inffast.c zutil.c
 $AR rcs "$prefix/lib/libz.a" ./*.o
 cp zlib.h zconf.h "$prefix/include"
)
(
 cd bzip2-1.0.8
 $CC $CFLAGS -DBZ_NO_STDIO -c bzlib.c decompress.c huffman.c crctable.c randtable.c
 $AR rcs "$prefix/lib/libbz2.a" ./*.o
 cp bzlib.h "$prefix/include"
)
(
 cd xz-5.8.5
 ./configure --prefix="$prefix" --host=wasm32-wasi --enable-static --disable-shared --disable-nls --disable-threads --disable-doc --disable-assembler --disable-xz --disable-xzdec --disable-lzmadec --disable-lzmainfo --disable-lzma-links --disable-scripts --disable-encoders --disable-microlzma --disable-lzip-decoder --disable-dependency-tracking
 make -s -j3 install
)
ls -lh "$prefix/lib"

(
cd libarchive-3.8.12
./configure --prefix="$prefix" --host=wasm32-wasi --disable-shared --enable-static --disable-bsdtar --disable-bsdcat --disable-bsdcpio --disable-bsdunzip \
 --disable-posix-regex-lib --disable-dependency-tracking --disable-acl --disable-xattr \
 --without-libb2 --without-iconv --without-lz4 --without-zstd --without-lzo2 --without-cng --without-mbedtls --without-nettle --without-openssl --without-md --without-xml2 --without-xmllite --without-bsdxml --without-expat
)

lib=$here/libarchive-3.8.12
mkdir -p objects
cd objects
parts=(acl check_magic crc32 entry entry_sparse entry_stat entry_xattr options ppmd7 read read_open_memory read_set_options
 read_support_filter_{bzip2,none,xz} read_support_format_{7zip,rar,rar5,raw}
 string string_sprintf util time virtual blake2s_ref blake2sp_ref)
sources=()
for part in "${parts[@]}"; do sources+=("$lib/libarchive/archive_${part}.c"); done
$CC $CPPFLAGS $CFLAGS -I"$lib" -I"$lib/libarchive" -DHAVE_CONFIG_H=1 -D__LIBARCHIVE_STATIC \
  -c "${sources[@]}" ../reader.c
$CC -mexec-model=reactor -Oz $LDFLAGS -Wl,--strip-all,--gc-sections,--max-memory=134217728,-z,stack-size=1048576 \
  -o ../unpack.wasm ./*.o -llzma -lbz2 -lz
cd ..
sha256sum unpack.wasm
if [[ -n "$candidate" ]]; then
  install -m 0644 unpack.wasm "$candidate"
else
  cmp unpack.wasm "$src/../../src/pages/files/packed.wasm"
  echo "Matched the shipped archive reader."
fi
