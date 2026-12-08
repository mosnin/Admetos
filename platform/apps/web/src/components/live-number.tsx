

/**
 * <LiveNumber>: the one number primitive for figures that change while
 * someone is looking at them. A thin wrapper over NumberFlow
 * (`@number-flow/react` 0.6.x) so every call site formats and animates the
 * same way, and so a product that already has an AnimatedNumber / LiveNumber
 * primitive swaps its internals here and every call site follows.
 *
 *   <LiveNumber value={openTasks} />
 *   <LiveNumber value={0.42} format={{ style: "percent" }} />
 *   <LiveNumber value={1299} format={{ style: "currency", currency: "USD" }} />
 *   <LiveNumber value={secondsLeft} format={{ minimumIntegerDigits: 2 }} />
 *
 * Formatting is Intl.NumberFormat through `format` and `locales`; never
 * pre-format into a string (that turns the roll into a swap).
 * NumberFlow follows prefers-reduced-motion itself (respectMotionPreference
 * defaults to true): with it on, the value changes without the roll.
 * The rendered element is role="img" with the formatted value as its label,
 * so screen readers read the number, not its digit columns.
 */

import NumberFlow, { type Format } from "@number-flow/react";
import type { CSSProperties } from "react";

export type LiveNumberProps = {
  value: number;
  format?: Format;
  /** Defaults to the document's language. */
  locales?: Intl.LocalesArgument;
  /** Text before or after the number that belongs to it (e.g. "+" or " left"). */
  prefix?: string;
  suffix?: string;
  /**
   * Which way the digits roll. Default: up when the value grows, down when it
   * shrinks (`trend={(old, next) => Math.sign(next - old)}`). Use 0 for
   * values that are not a count (a clock's minutes).
   */
  trend?: number | ((oldValue: number, value: number) => number);
  /** Set false for the first paint of a value the reader has not seen change. */
  animated?: boolean;
  className?: string;
  style?: CSSProperties;
};

export function LiveNumber({
  value,
  format,
  locales,
  prefix,
  suffix,
  trend,
  animated = true,
  className,
  style,
}: LiveNumberProps) {
  return (
    <NumberFlow
      value={value}
      format={format}
      locales={locales}
      prefix={prefix}
      suffix={suffix}
      trend={trend}
      animated={animated}
      className={className}
      // Tabular figures keep columns from shifting while digits roll.
      style={{ fontVariantNumeric: "tabular-nums", ...style }}
    />
  );
}

export { NumberFlowGroup } from "@number-flow/react";
