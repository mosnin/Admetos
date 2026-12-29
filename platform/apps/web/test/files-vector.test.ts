import { describe, expect, it } from "vitest";
import { staticVector } from "../src/pages/files/static-vector";
import { family, fileSupport } from "../src/pages/files/support";
import { format } from "../src/pages/files/formats";

describe("Static SVG preview", () => {
  it("keeps an editable source and describes the separate drawing", () => {
    const file = { name: "Badge.SVG", kind: "other" as const, mediaType: "image/svg+xml" };
    expect(format(file)).toMatchObject({ reader: "code", label: "SVG" });
    expect(family(file)).toBe("vector");
    expect(fileSupport().vector.types).toBe("SVG");
  });
  it("rebuilds dimensions, local gradients, styles, shape references and escaped labels", () => {
    const { body, diagram } = staticVector(
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 20 120 90"><title>Red &amp; blue</title>' +
        "<style>.letter { font-size: 12px; text-anchor: middle; fill: white }</style>" +
        '<defs><linearGradient id="sky" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f23"/><stop offset="100%" style="stop-color:rgb(0,50,230)"/></linearGradient>' +
        '<g id="dot"><circle fill="#ccc" cx="8" cy="8" r="5"/></g></defs>' +
        '<path fill="url(#sky)" d="M10 0 L0 90h120Z"/><use href="#dot" x="4" y="3"/>' +
        '<text class="letter" x="64" y="50" transform="rotate(15 20 10)">A &amp; &lt;B&gt; <tspan>❤</tspan></text></svg>',
    );
    expect(diagram).toEqual({ title: "Red & blue", width: 120, height: 90, incomplete: false });
    expect(body).toContain('viewBox="-10 20 120 90"');
    expect(body).toContain('fill="url(#paint0)"');
    expect(body).toContain('stop-color="rgb(0,50,230)"');
    expect(body).toContain('gradientUnits="userSpaceOnUse"');
    expect(body).toContain('font-size="12px"');
    expect(body).toContain('transform="rotate(15 20 10)"');
    expect(body).toContain('transform="translate(4 3)"');
    expect(body).toContain("A &amp; &lt;B&gt;");
    expect(body).not.toMatch(/href|<style|<use/);
  });
  it("does not copy scripts, navigation, links, embedded documents, animations, images, imports, effect references or arbitrary attributes", () => {
    const { body, diagram } = staticVector(
      '<svg onload="unused" xml:base="https://unused"><script>unused</script><image href="https://unused"/>' +
        '<style>@import url("https://unused");.red{fill:url(https://unused)}</style><foreignObject><iframe src="//unused"></iframe></foreignObject>' +
        '<a href="/unused"><circle cx="50" cy="30" r="4" onfocus="unused"/></a>' +
        '<rect fill="url(https://unused)" style="stroke:url(#missing);opacity:0.8;cursor:unused;clip-path:url(#a)" data-x="unused">' +
        '<animate attributeName="x" dur="1s"/><set attributeName="href"/></rect><use href="https://unused"/></svg>',
    );
    expect(diagram.incomplete).toBe(true);
    expect(body).toContain('opacity="0.8"');
    expect(body).toContain('cx="50"');
    expect(body).not.toMatch(/unused|animate|image|script|style|url|href|foreignObject|onfocus|onload|object|<a |<set /i);
  });
  it("ignores values outside supported paint, number and transform syntax", () => {
    const { body } = staticVector(
      '<svg width="48" height="24"><circle fill="rgb(3, 5, 0)&quot; q=&quot;" transform="translate(1000000000)" stroke="rgb(3 4 5)" cx="1e300" cy="12"/><path d="M2 .45 L-10.3 3.55e-1 z" style="stroke:var(--x);font-family:unused"/></svg>',
    );
    expect(body).not.toMatch(/transform=|fill=|cx=|unused|var|q=/);
    expect(body).toContain('stroke="rgb(3 4 5)"');
    expect(body).toContain('d="M2 .45 L-10.3 3.55e-1 z"');
  });
  it("limits source size, drawable count, references, numeric complexity and viewport", () => {
    expect(() => staticVector("x".repeat(1024 * 1024 + 1))).toThrow();
    expect(() => staticVector("<svg><script>0</script></svg>")).toThrow();
    expect(() => staticVector("<svg>" + "<g>".repeat(50) + "<path/></svg>")).toThrow();
    expect(() => staticVector("<svg>" + "<path/>".repeat(13000) + "</svg>")).toThrow();
    expect(() => staticVector('<svg viewBox="0 0 4000000 0"><rect/></svg>')).toThrow();
    expect(() => staticVector('<svg><path d="M' + "1 ".repeat(110000) + '"/></svg>')).toThrow();
    const { body, diagram } = staticVector(
      '<svg width="10000" height="5000"><g id="loop"><use href="#loop"/><path d="M0 0L10 10"/></g></svg>',
    );
    expect(body.length).toBeLessThan(500);
    expect(diagram).toMatchObject({ width: 2048, height: 1024, incomplete: true });
    expect(body).not.toContain("<use");
  });
});
