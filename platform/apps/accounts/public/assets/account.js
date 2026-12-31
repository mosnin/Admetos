// Native form submission and authorization stay with Accounts.
(() => {
  const menu = document.getElementById("ad-menu");
  if (menu && "showPopover" in menu) {
    const mobile = matchMedia("(max-width: 760px)");
    const layout = () => {
      if (mobile.matches) menu.popover = "auto";
      else menu.removeAttribute("popover");
    };
    layout();
    mobile.addEventListener("change", layout);
  }

  const find = document.querySelector(".product-search");
  if (find) {
    const input = find.querySelector("input");
    const entries = [...document.querySelectorAll("[data-product]")];
    const summary = document.querySelector(".product-results");
    if (!entries.length || !input || !summary) return;
    find.hidden = false;
    const filter = () => {
      const terms = input.value.trim().toLocaleLowerCase().split(/\s+/);
      let total = 0;
      for (const item of entries) {
        const haystack = item.textContent.toLocaleLowerCase();
        item.hidden = !terms.every(term => haystack.includes(term));
        if (!item.hidden) total++;
      }
      summary.hidden = !input.value.trim();
      summary.textContent = total ? total + (total === 1 ? " product" : " products")
        : "No matches in this view. Try another name or category.";
    };
    input.addEventListener("input", filter);
    window.addEventListener("pageshow", filter);
    filter();
  }
})();
