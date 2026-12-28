const WINDOW_SECONDS = 300;
const SIGNATURE = /^t=(0|[1-9][0-9]{0,15}),v1=([0-9a-f]{64})$/;

export function seconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("invalid webhook time");
  return value;
}

/** Cheap preflight only. Never treat the parsed field as proof of origin. */
export function freshSignature(
  header: string | null | undefined,
  opts: { toleranceSeconds?: number; nowSeconds?: number } = {},
) {
  if (!header) throw new Error("missing signature");
  // Neither repeated parameters nor concatenated HTTP fields are a rotation
  // protocol. For overlapping keys, try the same proof against each bound key.
  const parts = typeof header === "string" && header.length <= 86 && SIGNATURE.exec(header);
  if (!parts || parts[0] !== header) throw new Error("malformed signature");
  const t = seconds(Number(parts[1]));
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) throw new TypeError("invalid webhook options");
  const { nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = WINDOW_SECONDS } = opts;
  const now = seconds(nowSeconds);
  if (seconds(toleranceSeconds) > WINDOW_SECONDS) throw new RangeError("invalid webhook tolerance");
  if (Math.abs(now - t) > toleranceSeconds) throw new Error("stale signature");
  return { t, hex: parts[2]! };
}
