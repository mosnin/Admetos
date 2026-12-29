import { describe, expect, it } from "vitest";
import { fit, frame, photos, photoStatus, reframe } from "../src/pages/files/photo-model";
import type { DriveFileDetail, DriveItem } from "../src/client/types";

const pic = (id: string): DriveItem => ({
  id,
  name: "Private " + id + ".png",
  kind: "image",
  versionId: "ver_" + id,
  app: "drive",
  mediaType: "image/png",
  urn: ("urn:admetos:drive:file:" + id) as DriveItem["urn"],
  updatedAt: "2026-06-12T12:00:00Z",
  by: { kind: "user", name: "Anne" },
  sizeBytes: 2192,
  thumbnail: true,
});
const one = pic("1"),
  two = pic("2");
const file: DriveFileDetail = { item: one, mediaType: "image/png", version: 1, excerpt: null, versions: [], shares: [] };
describe("Photo viewer", () => {
  it("saves only ordered, distinct photo references and handles an isolated deep link", () => {
    const reel = photos(two, [
      one,
      { ...pic("7"), name: "Article.md", kind: "document", mediaType: "text/markdown" },
      pic("1"),
      { ...pic("4"), trashedAt: one.updatedAt },
      two,
      { ...pic("3"), versionId: undefined },
      { ...pic("5"), name: "a.svg", mediaType: "image/svg+xml" },
    ]);
    expect(reel?.start).toBe(1);
    expect(reel?.images.map((i) => i.id)).toEqual(["1", "2"]);
    expect(JSON.stringify(reel)).not.toMatch(/Private|Anne|urn:/);
    expect(photos(one, [two])?.images).toEqual([{ id: one.id, version: one.versionId, thumbnail: true }]);
  });
  it("binds originals to the visible, authorized revision", () => {
    const current = photos(one, [])!.images[0]!;
    expect(photoStatus(current, file)).toBe("ready");
    expect(photoStatus(current, { ...file, item: two })).toBe("unavailable");
    expect(photoStatus(current, { ...file, mediaType: "image/svg+xml" })).toBe("unsupported");
    expect(photoStatus(current, { ...file, item: { ...one, versionId: "ver_new" } })).toBe("changed");
    expect(photoStatus(current, { ...file, delivery: { denied: ["download"], inherited: [], workspace: [] } })).toBe("unavailable");
  });
  it("fits rotated photos and clamps panning on both axes", () => {
    const image = { width: 1200, height: 800 },
      box = { width: 600, height: 400 };
    expect(frame(image, box, fit)).toEqual({ ...box, x: 0, y: 0 });
    const turned = frame(image, box, { ...fit, turns: 1 });
    expect(turned.width).toBe(400);
    expect(turned.height).toBeCloseTo(800 / 3);
    const dragged = reframe(image, box, fit, 2, { x: 0, y: 0 }, { x: 1400, y: -700 });
    expect(dragged).toEqual({ turns: 0, x: 300, y: -200, zoom: 2 });
    expect(reframe(image, box, dragged, 0.1, { x: -200, y: 200 })).toEqual(fit);
    expect(reframe(image, box, fit, 24, { x: 0, y: 0 }).zoom).toBe(8);
  });
  it("preserves a tapped point while zooming or moving a pinch midpoint", () => {
    const box = { width: 500, height: 500 };
    const next = reframe(box, box, fit, 3, { x: 50, y: -20 }, { x: 65, y: -12 });
    expect(next).toEqual({ zoom: 3, turns: 0, x: -85, y: 48 });
    expect(reframe(box, box, next, 1, { x: 65, y: -12 }, { x: 50, y: -20 })).toEqual(fit);
  });
});
