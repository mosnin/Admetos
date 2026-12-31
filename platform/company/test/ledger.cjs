const assert = require("node:assert/strict");

// Exercise the final DOM (including the chart stylesheet and the embedded font).
// The scroll viewport must finish before navigation even at the end of the list.
module.exports = async function ledger(
  p,
  name,
  widths = [320, 390, 768, 1024, 1280],
) {
  const before = p.viewportSize();
  await p.locator("tbody tr").first().waitFor();
  const tables = p.locator("main table");
  assert.equal(await tables.count(), 1, name + " stacks tables");
  for (const width of widths) {
    await p.setViewportSize({ width, height: 800 });
    for (const scale of width === 390 ? [100, 120] : [100]) {
      await p.evaluate(async (scale) => {
        document.documentElement.style.fontSize = scale + "%";
        await document.fonts.ready;
      }, scale);
      await p.waitForTimeout(130);
      await tables.locator("th button").first().click();
      await tables.locator("tbody tr").last().scrollIntoViewIfNeeded();
      const issues = await p.evaluate(() => {
        const issues = [],
          page = document.querySelector("main"),
          nav = document.querySelector("nav");
        const rect = (x) => x.getBoundingClientRect();
        const table = document.querySelector("main table"),
          w = rect(page),
          t = rect(table),
          r = rect(nav);
        const root = parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        const check = (ok, msg) => {
          if (!ok) issues.push(msg);
        };
        check(document.fonts.check("400 17px Inter"), "Inter missing");
        check(t.left >= w.left - 1 && t.right <= w.right + 1, "table clipped");
        check(
          document.documentElement.scrollWidth <= innerWidth,
          "page overflow",
        );
        if (r.top > innerHeight / 2) {
          check(w.bottom <= r.top + 1, "nav on scroller");
          check(
            rect(table.querySelector("tbody tr:last-child")).bottom <=
              r.top + 1,
            "nav on final row",
          );
          for (const button of nav.querySelectorAll("button:not(.secondary)")) {
            const a = rect(button),
              b = rect(button.querySelector("svg"));
            check(
              Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < 1.1,
              "misaligned nav icon",
            );
          }
        }
        const header = [...table.querySelectorAll("th")].map(rect);
        let end = rect(table.querySelector("thead")).bottom;
        for (const row of table.querySelectorAll("tbody tr")) {
          const y = rect(row);
          check(
            y.top >= end - 1 && y.height >= 44 && y.height <= root * 3.4,
            "row height or collision",
          );
          end = y.bottom;
          for (const [i, cell] of [...row.cells].entries()) {
            const box = rect(cell),
              el = cell.querySelector(".cell"),
              style = getComputedStyle(el);
            check(Math.abs(header[i].x - box.x) < 1, "header alignment");
            check(
              style.whiteSpace === "nowrap" && rect(el).height <= root * 1.5,
              "second line",
            );
            if (i === 0 || cell.classList.contains("timestamp")) {
              check(style.fontFamily.startsWith("Inter"), "family");
              check(
                Math.abs(
                  parseFloat(style.fontSize) - (root * (i ? 13 : 17)) / 16,
                ) < 0.05,
                "type size " + style.fontSize,
              );
              check(
                Math.abs(
                  parseFloat(style.lineHeight) - (root * (i ? 18 : 22)) / 16,
                ) < 0.05,
                "line height " + style.lineHeight,
              );
            }
          }
        }
        return [...new Set(issues)];
      });
      assert.deepEqual(
        issues,
        [],
        name + " " + width + "px " + scale + "% " + issues.join(", "),
      );
      if (
        process.env.CAPTURES &&
        (width === 390 || width === 1280) &&
        scale === 100
      )
        await p.screenshot({
          path: process.env.CAPTURES + "/" + name + width + ".png",
        });
      await tables.locator("th button").first().click();
    }
  }
  await p.evaluate(() => {
    document.documentElement.style.fontSize = "";
    window.scrollTo(0, 0);
    document.querySelector("main").scrollTo(0, 0);
  });
  await p.setViewportSize(before);
  console.log(
    "PASS",
    name,
    "single-line rows, type, alignment and navigation",
    widths,
  );
};
