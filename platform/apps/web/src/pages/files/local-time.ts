/** Wall times contain no zone. Never let Date silently move a missing
 * hour, or silently select one of two versions saved in a repeated hour. */
export function wallClock(iso: string) {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 23);
}
export function possibleInstants(input: string): string[] {
  // Browsers can omit zero seconds and trailing fractional zeroes.
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(input);
  if (!parts || parts[1]!.startsWith("0000")) return [];
  const normalized = parts[1] + ":" + (parts[2] ?? "00") + "." + (parts[3] ?? "").padEnd(3, "0");
  const wall = Date.parse(normalized + "Z");
  if (!Number.isFinite(wall)) return [];
  const instants = new Set<string>();
  // Collect offsets on both sides, including transitions shorter than an hour.
  for (const sample of [wall - 86400000, wall, wall + 86400000]) {
    const iso = new Date(wall + new Date(sample).getTimezoneOffset() * 60000).toISOString();
    if (wallClock(iso) === normalized) instants.add(iso);
  }
  return [...instants].sort();
}

export function preciseTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    timeZoneName: "shortOffset",
  });
}

/** The local date is already in the field. Put the distinction first
 * so a native select can show the whole choice on a narrow screen. */
export function occurrence(iso: string, index: number) {
  const offset = -new Date(iso).getTimezoneOffset();
  const two = (value: number) => String(value).padStart(2, "0");
  return (
    (index === 0 ? "First" : "Second") +
    " · UTC" +
    (offset < 0 ? "−" : "+") +
    two(Math.floor(Math.abs(offset) / 60)) +
    ":" +
    two(Math.abs(offset) % 60)
  );
}
