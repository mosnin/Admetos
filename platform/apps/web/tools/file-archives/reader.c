/* Files archive reader. Each instance opens one in-memory archive, then is
 * discarded. No filesystem extraction, password support or process execution.
 * See build.sh for exact inputs, the module's memory cap and license notices. */
#include <archive.h>
#include <archive_entry.h>
#include <locale.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define EXPORT(name) __attribute__((export_name(#name)))
#define MIB (1024u * 1024u)
#define INPUT_MAX (24u * MIB)
#define OUTPUT_MAX (64u * MIB)
#define BLOCK (64u * 1024u)
#define NAMES_MAX (4u * MIB)
#define COUNT_MAX 10000u

enum { SEVEN = 1, RAR4, RAR5, BZIP2, XZ };
enum { INVALID = -1, PROTECTED = -2, TOO_BIG = -3 };
static struct archive *reader;
static struct archive_entry *entry;
static unsigned char *data, block[BLOCK];
static uint32_t length, names, budget, count;
static int selected, expected, in_entry;

/* No stdio is linked into the bzip2 decoder. */
void bz_internal_error(int errcode) { (void)errcode; __builtin_trap(); }

EXPORT(reserve) uintptr_t reserve(uint32_t size) {
  if (data || !size || size > INPUT_MAX) return 0;
  data = malloc(size);
  length = size;
  return (uintptr_t)data;
}

EXPORT(start) int start(int kind, uint32_t max) {
  if (!data || reader || max > OUTPUT_MAX) return INVALID;
  setlocale(LC_CTYPE, "C.UTF-8");
  budget = max;
  selected = kind;
  reader = archive_read_new();
  if (!reader) return TOO_BIG;

  int value;
  switch (kind) {
    case SEVEN: value = archive_read_support_format_7zip(reader); break;
    case RAR4: value = archive_read_support_format_rar(reader); break;
    case RAR5: value = archive_read_support_format_rar5(reader); break;
    case BZIP2:
    case XZ:
      if (archive_read_support_format_raw(reader) != ARCHIVE_OK) return INVALID;
      value = kind == XZ ? archive_read_support_filter_xz(reader) : archive_read_support_filter_bzip2(reader);
      break;
    default: return INVALID;
  }
  if (value != ARCHIVE_OK || archive_read_open_memory(reader, data, length) != ARCHIVE_OK) return INVALID;
  /* Never interpret a different compression filter or a stack of filters. */
  int filter = kind == XZ ? ARCHIVE_FILTER_XZ : kind == BZIP2 ? ARCHIVE_FILTER_BZIP2 : ARCHIVE_FILTER_NONE;
  if (archive_filter_count(reader) != (filter == ARCHIVE_FILTER_NONE ? 1 : 2) ||
      archive_filter_code(reader, 0) != filter) return INVALID;
  return 0;
}

/* 0 EOF, 1 ordinary, 2 directory, 3 symbolic link, 4 hard link, 5 special.
 * Only a regular file is allowed to contribute any data. */
EXPORT(next) int next(void) {
  if (!reader || in_entry) return INVALID;
  entry = NULL;
  int status = archive_read_next_header(reader, &entry);
  if (archive_read_has_encrypted_entries(reader) > 0 ||
      (status == ARCHIVE_OK && entry && archive_entry_is_encrypted(entry))) return PROTECTED;
  if (status == ARCHIVE_EOF) return 0;
  if (status != ARCHIVE_OK || !entry) return INVALID;
  if (++count > COUNT_MAX) return TOO_BIG;
  in_entry = 1;
  if (selected == BZIP2 || selected == XZ) {
    expected = -1;
    return count == 1 ? 1 : INVALID;
  }
  if (!archive_entry_size_is_set(entry)) return INVALID;
  int64_t size = archive_entry_size(entry);
  if (size < 0 || size > budget) return TOO_BIG;
  expected = (int)size;
  int type = archive_entry_filetype(entry);
  int result = archive_entry_hardlink(entry) ? 4 : type == AE_IFREG ? 1 :
    type == AE_IFDIR ? 2 : type == AE_IFLNK ? 3 : 5;
  if (result != 1 && size) return INVALID;
  return result;
}

EXPORT(path) uintptr_t path(void) {
  const char *name = archive_entry_pathname_utf8(entry);
  if (!name) return 0;
  size_t n = strnlen(name, 4097);
  if (!n || n > 4096 || names + n > NAMES_MAX) return 0;
  names += n;
  return (uintptr_t)name;
}

EXPORT(buffer) uintptr_t buffer(void) { return (uintptr_t)block; }

EXPORT(pull) int pull(void) {
  if (!entry || !in_entry) return INVALID;
  int n = (int)archive_read_data(reader, block, BLOCK);
  if (n < 0) return INVALID;
  if (!n) {
    in_entry = 0;
    return expected > 0 ? INVALID : 0;
  }
  if ((uint32_t)n > budget || n > (int)BLOCK) return TOO_BIG;
  if (expected >= 0) {
    if (n > expected) return INVALID;
    expected -= n;
  }
  budget -= n;
  return n;
}

EXPORT(finish) int finish(void) {
  if (!reader || in_entry || !count) return INVALID;
  if ((selected == XZ || selected == BZIP2) && archive_filter_bytes(reader, -1) != length) return INVALID;
  if (archive_read_free(reader) != ARCHIVE_OK) return INVALID;
  reader = NULL;
  free(data);
  return 0;
}
