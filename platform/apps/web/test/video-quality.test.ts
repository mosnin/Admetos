import { describe, it, expect } from "vitest";
import { nextQuality, savesData } from "../src/pages/files/video-quality";

describe("opting in to automatic quality", () => {
  it("retains the current stream when the browser gives no useful network estimate", () => {
    for (const hint of [undefined, {}, { downlink: NaN }, { downlink: 0 }, { effectiveType: "4g" }]) {
      expect(nextQuality("original", hint, false, 40e6, 32)).toBe("original");
    }
    expect(nextQuality("original", { downlink: 2 }, false, null, 32)).toBe("original");
    expect(nextQuality("original", { downlink: 2 }, false, 40e6, 0)).toBe("original");
  });
  it("reserves bandwidth, respects data saving and avoids upgrades", () => {
    for (const hint of [{ saveData: true }, { effectiveType: "3g" }, { downlink: 0.75 }]) {
      expect(nextQuality("original", hint, false, 40e6, 32)).toBe("compact");
      expect(nextQuality("mobile", hint, false, 40e6, 32)).toBe("compact");
    }
    const original = 40e6; // 10 Mbps over 32 seconds
    expect(nextQuality("original", { downlink: 12 }, false, original, 32)).toBe("mobile");
    expect(nextQuality("original", { downlink: 15 }, false, original, 32)).toBe("original");
    expect(nextQuality("mobile", { downlink: 15 }, false, original, 32)).toBe("mobile");
    expect(nextQuality("compact", { downlink: 15 }, false, original, 32)).toBe("compact");
  });
  it("steps down on sustained waits, including browsers with no connection API", () => {
    expect(nextQuality("original", undefined, true, null, 0)).toBe("mobile");
    expect(nextQuality("mobile", undefined, true, null, 0)).toBe("compact");
    expect(nextQuality("compact", undefined, true, null, 0)).toBe("compact");
  });
  it("checks the actual encoded length before changing streams", () => {
    expect(savesData(1201, 1200)).toBe(true);
    for (const size of [1200, 1201, NaN, Infinity, -10, 0]) expect(savesData(1200, size)).toBe(false);
    expect(savesData(null, 1)).toBe(false);
  });
});
