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

  /*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
  // Apollo Design / Bencho Checklist. A single spring drives the box,
  // tick and rule, with the last two clamped to the length of their paths.
  const checklist = document.querySelector("[data-orbit-bencho=checklist]");
  if (checklist && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const animate = () => {
      if (!checklist.open) return;
      for (const item of checklist.querySelectorAll("[data-done=true]")) {
        const square=item.querySelector(".chk-box i"), tick=item.querySelector("path"), rule=item.querySelector("strong i");
        let current=0, velocity=0, prev=0;
        const update = (now) => {
          const dt=prev ? Math.min(2.5, (now-prev)/16.67) : 1;
          prev=now;
          velocity += (1-current)*.16*dt;
          velocity *= Math.pow(.72,dt);
          current += velocity*dt;
          if (Math.abs(1-current)<.02 && Math.abs(velocity)<.02 || !checklist.open) current=1;
          const held=Math.max(0,Math.min(1,current));
          square.style.transform="scale("+current+")";
          tick.style.strokeDashoffset=String(1-held);
          rule.style.transform="scaleX("+held+")";
          if (current!==1) requestAnimationFrame(update);
        };
        requestAnimationFrame(update);
      }
      checklist.removeEventListener("toggle",animate);
    };
    if(checklist.open) animate();
    else checklist.addEventListener("toggle",animate);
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
