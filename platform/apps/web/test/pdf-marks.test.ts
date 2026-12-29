import { describe, expect, it } from "vitest";
import { checked, extend, hit, maxStroke, emptyMarks, revise, toAnnotation, withinBounds, type Stroke } from "../src/pages/files/pdf-marks";

const pen: Stroke = {
  tool: "Pen",
  page: 3,
  ink: "Black",
  weight: 2,
  points: [
    [0, 0],
    [20, 20],
  ],
};
const types = { HIGHLIGHT: 9, INK: 15 };
describe("Portable PDF marks", () => {
  it("serializes real ink, preserving every vertex in both the portable geometry and the drawn appearance", () => {
    const item = toAnnotation(extend(pen, [18, -3]), types, 7);
    expect(item).toMatchObject({
      annotationType: 15,
      pageIndex: 2,
      date: 7,
      color: [24, 33, 57],
      rect: [-1, -4, 21, 21],
      opacity: 1,
      thickness: 2,
      paths: {
        points: [[0, 0, 20, 20, 18, -3]],
        lines: [[NaN, NaN, NaN, NaN, 0, 0, NaN, NaN, NaN, NaN, 20, 20, NaN, NaN, NaN, NaN, 18, -3]],
      },
    });
    expect(toAnnotation({ ...pen, tool: "Marker" }, types, 8)).toMatchObject({ opacity: 0.38, thickness: 12, rect: [-6, -6, 26, 26] });
  });
  it("orders quad points even on pages with non-zero origins and reversed drag directions", () => {
    const region: Stroke = {
      ...pen,
      tool: "Highlight",
      points: [
        [62, 8],
        [-30, 14],
      ],
    };
    expect(toAnnotation(region, types, 0)).toMatchObject({
      annotationType: 9,
      quadPoints: [-30, 14, 62, 14, -30, 8, 62, 8],
      rect: [-30, 8, 62, 14],
      opacity: 0.48,
    });
    expect(toAnnotation({ ...region, tool: "Box" }, types, 0)).toMatchObject({
      annotationType: 15,
      paths: { points: [[62, 8, -30, 8, -30, 14, 62, 14, 62, 8]] },
    });
  });
  it("distinguishes a stroke edge from a transparent interior", () => {
    expect(hit(pen, [0, 16], 0.5)).toBe(false);
    expect(hit(pen, [15, 14], 0)).toBe(true);
    expect(hit({ ...pen, tool: "Box" }, [10, 10], 0)).toBe(false);
    expect(hit({ ...pen, tool: "Box" }, [10, 20], 0)).toBe(true);
    expect(hit({ ...pen, tool: "Highlight" }, [10, 10], 0)).toBe(true);
    expect(hit({ ...pen, points: [[1, 1]] }, [1, 1], 0)).toBe(true);
  });
  it("throws away redo after new input and bounds retained history", () => {
    let state = revise(emptyMarks, [pen]);
    expect(revise(revise(state, "undo"), "redo").current).toEqual([pen]);
    expect(revise(revise(state, "undo"), [pen]).future).toEqual([]);
    for (let i = 0; i < 120; i++) state = revise(state, [{ ...pen, page: i + 1 }]);
    expect(state.past).toHaveLength(64);
  });
  it("rejects oversized and invalid strokes before serialization", () => {
    const large = { ...pen, points: Array(maxStroke).fill([3, 3]) };
    expect(checked({ ...pen, page: 0 })).toBe(false);
    expect(checked({ ...pen, points: [[1, NaN]] })).toBe(false);
    expect(
      checked({
        ...pen,
        tool: "Line",
        points: [
          [0, 1],
          [0, 1],
        ],
      }),
    ).toBe(false);
    expect(
      checked({
        ...pen,
        tool: "Box",
        points: [
          [9, 0],
          [9, 4],
        ],
      }),
    ).toBe(false);
    expect(checked({ ...pen, points: [] })).toBe(false);
    expect(extend(large, [0, 4])).toBe(large);
    expect(withinBounds(Array(401).fill(pen))).toBe(false);
    expect(withinBounds(Array.from({ length: 41 }, (_, i) => ({ ...pen, page: i + 1 })))).toBe(false);
    expect(withinBounds(Array(25).fill(large))).toBe(false);
    expect(withinBounds([pen])).toBe(true);
  });
});
