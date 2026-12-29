import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpClient } from "../src/client/http";
import { format } from "../src/pages/files/formats";
import { TextSample } from "../src/pages/files/tiles";
import { visibleRead } from "../src/pages/files/visible-read";

function sample(name: string, text: string) {
  return renderToStaticMarkup(<TextSample {...format({ name, kind: "other" })} text={text} />);
}
describe("Listing previews", () => {
  it("shows a bounded table including real, quoted and empty cells", () => {
    const result = sample("Export.csv", 'Activity,Minutes,Rate,Sum,Internal\r\n"Plan, Q1",45,,=1+2,hidden\r\n' + "1,2,3,4,5\r\n".repeat(30));
    expect(result).toContain("Plan, Q1");
    expect(result).toContain('data-numeric="true">45<');
    expect(result).toContain("=1+2");
    expect(result).not.toContain("Internal");
    expect(result).not.toContain(">hidden<");
    expect(result).toContain("<i>D</i>");
    expect(result).toContain("<i>7</i>");
    expect(result).not.toContain("<i>8</i>");
  });
  it.each([
    ["Export.csv", ";"],
    ["Report.tsv", "\t"],
  ])("reads %s with a local delimiter", (name, sep) => {
    const text = "Name|Total\r\nTools|€23.50\r\nFood|$12".replaceAll("|", sep);
    const result = sample(name, text);
    expect(result).toContain("<i>B</i>");
    expect(result).toContain('data-numeric="true">€23.50<');
  });
  it("keeps formatting inert and discards destinations and the rest of the text", () => {
    const result = sample(
      "Brief.md",
      "# Plan\n- **Text**\n![sample](https://example.com/review)\n<img src=x>\n" + "x".repeat(340) + "after",
    );
    expect(result).toContain('data-style="title">Plan<');
    expect(result).toContain('data-style="bullet">Text<');
    expect(result).toContain("&lt;img src=x&gt;");
    expect(result).not.toMatch(/<img|https:|after/);
    expect(result).toContain('aria-hidden="true"');
  });
  it("numbers code and shows tokens as plain text, including angle brackets", () => {
    const result = sample("Widget.ts", 'const name = "<img src=x>";\n// title');
    expect(result).toContain("<i>2</i>");
    expect(result).toContain('data-tone="word">const<');
    expect(result).toContain('data-tone="muted">// title<');
    expect(result).not.toContain("<img");
  });
});
describe("Per-listing badge refresh", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it("does not start after pagehide, resumes once on restore and stops old reads", async () => {
    const page = new EventTarget(),
      doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("window", page);
    vi.stubGlobal("document", doc);
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const stop = visibleRead(async (signal) => {
      signals.push(signal);
    }, 130);
    page.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(180);
    expect(signals).toHaveLength(0);
    page.dispatchEvent(new Event("pageshow"));
    doc.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(180);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(signals[0]!.aborted).toBe(true);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(180);
    expect(signals).toHaveLength(2);
    stop();
    expect(signals[1]!.aborted).toBe(true);
    page.dispatchEvent(new Event("pageshow"));
    vi.advanceTimersByTime(180);
    expect(signals).toHaveLength(2);
  });
  it("passes cancellation through to the authenticated fetch", async () => {
    const ctrl = new AbortController();
    const client = httpClient(async (url, init) => {
      expect(url).toBe("/api/drive/actions");
      expect(init?.signal).toBe(ctrl.signal);
      return Response.json({});
    });
    expect(await client.files({ op: "exposure", ids: ["fil_a0123456789abcdef"] }, ctrl.signal)).toEqual({});
  });
});
