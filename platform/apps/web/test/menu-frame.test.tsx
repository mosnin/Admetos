// A menu is placed in viewport coordinates and then shifted by the frame its fixed position is measured from.
// Any ancestor with a transform makes that frame, including the individual translate, rotate and scale
// properties: an open sheet at `translate: 0px` once put Drive's "Open with" menu a sheet's width off screen.
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { frameOf } from "../src/components/data";
import { Sheet } from "../src/components/sheet";

type Style = Partial<Record<"transform" | "translate" | "rotate" | "scale" | "filter" | "perspective" | "backdropFilter" | "contain", string>>;
const PLAIN: Style = { transform: "none", translate: "none", rotate: "none", scale: "none", filter: "none", perspective: "none", backdropFilter: "none", contain: "none" };

/** A menu inside a container inside the body, with the container's style and box given. */
function menuIn(style: Style, box = { top: 6, left: 1034 }) {
  const body = { parentElement: null, style: PLAIN, getBoundingClientRect: () => ({ top: 0, left: 0 }) };
  const container = { parentElement: body, style: { ...PLAIN, ...style }, getBoundingClientRect: () => box };
  const menu = { parentElement: container, style: PLAIN };
  vi.stubGlobal("getComputedStyle", (el: { style: Style }) => el.style);
  return menu as unknown as HTMLElement;
}

afterEach(() => vi.unstubAllGlobals());

describe("frameOf", () => {
  it("is the viewport when nothing above the menu is transformed", () => {
    expect(frameOf(menuIn({}))).toEqual({ top: 0, left: 0 });
  });

  it("is the ancestor with a transform", () => {
    expect(frameOf(menuIn({ transform: "matrix(1, 0, 0, 1, 0, 0)" }))).toEqual({ top: 6, left: 1034 });
  });

  it.each([
    ["translate", "0px"],
    ["rotate", "0deg"],
    ["scale", "1"],
  ] as const)("is the ancestor whose %s is anything but none, even %s", (prop, value) => {
    expect(frameOf(menuIn({ [prop]: value }))).toEqual({ top: 6, left: 1034 });
  });
});

describe("Sheet", () => {
  it("carries no translate once open, so fixed menus inside it measure from the viewport", () => {
    const html = renderToString(
      <Sheet open={false} onClose={() => {}} title="File">
        body
      </Sheet>,
    );
    expect(html).toContain("open:translate-none");
    expect(html).not.toContain("open:translate-x-0");
  });
});
