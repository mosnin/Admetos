// Apache-2.0 · Polar / Orbit, adapted for Admetos. See NOTICE.md.
/// <reference lib="es2022.intl" />
export function getInitials(name: string) {
  const words = name.split('@')[0]!.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []
  if (!words.length) return '?'
  const segmenter =
    typeof Intl.Segmenter === 'undefined'
      ? null
      : new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return (words.length === 1 ? words : [words[0], words[words.length - 1]])
    .map((word) =>
      !word
        ? ''
        : !segmenter
          ? Array.from(word)[0]
          : segmenter.segment(word)[Symbol.iterator]().next().value?.segment,
    )
    .join('')
    .toLocaleUpperCase()
}
