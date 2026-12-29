type Sample = { at: number; bytes: number };
export type Sending = Sample & { rate: number };

// Combine concurrent parts in a single sliding window. The first reading
// can already include gigabytes held by the server. No resumed or retried
// bytes belong to the speed estimate for this attempt.
export class TransferRate {
  private samples: Sample[] = [];
  private last?: Sending;

  update(bytes: number, at = performance.now()): Sending {
    const previous = this.last;
    if (previous && bytes === previous.bytes) return previous;
    if (previous && (bytes < previous.bytes || at < previous.at || at - previous.at > 15000)) this.samples = [];
    const samples = this.samples;
    while (samples.length > 1 && samples[1]!.at < at - 12000) samples.shift();
    const start = samples[0];
    const rate = start && at - start.at >= 900 ? ((bytes - start.bytes) * 1000) / (at - start.at) : 0;
    if (!samples.length || at - samples.at(-1)!.at >= 120) samples.push({ bytes, at });
    return (this.last = { bytes, at, rate });
  }
}

export function timeRemaining(bytes: number, perSecond: number) {
  if (bytes <= 0 || perSecond <= 0 || !Number.isFinite(bytes / perSecond)) return "";
  const seconds = bytes / perSecond;
  if (seconds < 5) return "Under 5 s left";
  if (seconds < 55) return "About " + Math.ceil(seconds / 5) * 5 + " s left";
  if (seconds < 3540) return "About " + Math.ceil(seconds / 60) + " min left";
  if (seconds < 86400) return "About " + Math.ceil(seconds / 360) / 10 + " h left";
  return "Over a day left";
}
