export type StreamKind = "original" | "mobile" | "compact";
export type Quality = StreamKind | "auto";

export type NetworkHint = {
  downlink?: number;
  effectiveType?: string;
  saveData?: boolean;
};

export const qualityName = { original: "Original", mobile: "480p", compact: "240p" } as const;

/** All decisions are local to one opened version. The Network Information
 * API is optional. A sustained media stall also works in browsers that do
 * not expose any connection hints. Never oscillate between two streams. */
export function nextQuality(
  active: StreamKind,
  network: NetworkHint | undefined,
  waiting: boolean,
  originalBytes: number | null,
  seconds: number,
): StreamKind {
  if (active === "compact") return active;
  const downlink = network?.downlink;
  const measured = typeof downlink === "number" && Number.isFinite(downlink) && downlink > 0;
  const saving = !!network?.saveData;
  const slow = ["slow-2g", "2g", "3g"].includes(network?.effectiveType ?? "");
  if (saving || slow || (measured && downlink < 1)) return "compact";
  if (waiting) return active === "original" ? "mobile" : "compact";
  if (measured && active === "original" && originalBytes && seconds > 0 && Number.isFinite(seconds)) {
    // Mbps. Allow headroom for variable bitrate and competing transfers.
    const required = (8 * originalBytes * 1.35) / seconds / 1e6;
    if (required > downlink) return "mobile";
  }
  return active;
}

/** Prevent an automatic change that would spend more data, e.g. an
 * already efficient original or a short, static screen recording. */
export function savesData(current: number | null, proposed: number) {
  return current !== null && current > 0 && Number.isSafeInteger(proposed) && proposed > 0 && proposed < current;
}
