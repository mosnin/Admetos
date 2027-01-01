export type LiveNumberProps = {
  value: number
  format?: Intl.NumberFormatOptions
  locales?: Intl.LocalesArgument
  prefix?: string
  suffix?: string
  trend?: number
  animated?: boolean
}
export function LiveNumber({
  value,
  format,
  locales,
  prefix = '',
  suffix = '',
}: LiveNumberProps) {
  return prefix + value.toLocaleString(locales, format) + suffix
}
