// Tab rows (ui-tabs): mark which edges still hide tabs so only those fade, bring the current tab into view on
// load, and move between tabs with the arrow keys, Home and End. Without it the row still scrolls and every tab
// is still a link in the tab order.
(() => {
  const rows = document.querySelectorAll(".ui-tabs");
  for (const row of rows) {
    const mark = () => {
      const more = [];
      if (row.scrollLeft > 1) more.push("start");
      if (row.scrollLeft + row.clientWidth < row.scrollWidth - 1) more.push("end");
      if (more.length) row.dataset.more = more.join(" ");
      else delete row.dataset.more;
    };
    const current = row.querySelector('[aria-current="page"]');
    if (current && (current.offsetLeft < row.scrollLeft || current.offsetLeft + current.offsetWidth > row.scrollLeft + row.clientWidth)) {
      row.scrollLeft = Math.max(0, current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2);
    }
    mark();
    row.addEventListener("scroll", mark, { passive: true });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(mark).observe(row);
    row.addEventListener("keydown", (e) => {
      const tabs = [...row.querySelectorAll(".ui-tab")];
      const at = tabs.indexOf(document.activeElement);
      if (at < 0) return;
      const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined || !tabs[next]) return;
      e.preventDefault();
      tabs[next].focus();
      tabs[next].scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }
})();
