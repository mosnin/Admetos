const head = document.querySelector<HTMLElement>(".site-head")!;
const theme = document.querySelector<HTMLButtonElement>(".appearance")!;
const root = document.documentElement;
const prefers = matchMedia("(prefers-color-scheme: dark)");
const mode = () => root.dataset.theme || (prefers.matches ? "dark" : "light");
function showAppearance() {
  theme.title = mode() === "light" ? "Switch to dark mode" : "Switch to light mode";
  theme.setAttribute("aria-label", theme.title);
}
showAppearance();
prefers.addEventListener("change", showAppearance);
theme.addEventListener("click", () => {
  root.dataset.theme = mode() === "light" ? "dark" : "light";
  showAppearance();
  try { localStorage.setItem("admetos.theme", root.dataset.theme); } catch { /* tab only */ }
});

const menu = document.querySelector<HTMLElement>("#menu")!;
const trigger = document.querySelector<HTMLButtonElement>(".menu-trigger")!;
function openMenu(open: boolean) {
  menu.hidden = !open;
  trigger.setAttribute("aria-expanded", String(open));
  trigger.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
}
trigger.addEventListener("click", () => openMenu(menu.hidden));
head.addEventListener("focusout", event => {
  if (event.relatedTarget instanceof Node && !head.contains(event.relatedTarget)) openMenu(false);
});
document.addEventListener("click", event => {
  if (event.target instanceof Node && !head.contains(event.target)) openMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !menu.hidden) { openMenu(false); trigger.focus(); }
});
matchMedia("(min-width: 881px)").addEventListener("change", () => openMenu(false));

const search = document.querySelector<HTMLInputElement>(".product-controls input");
if (search) {
  const filters = [...document.querySelectorAll<HTMLButtonElement>("[data-filter]")];
  const products = [...document.querySelectorAll<HTMLElement>("[data-product]")];
  const groups = [...document.querySelectorAll<HTMLElement>("[data-collection]")];
  let selected = "";
  function apply() {
    const query = search!.value.trim().toLowerCase();
    for (const item of products) {
      item.hidden = !!((selected && item.dataset.category !== selected) ||
        !item.textContent?.toLowerCase().includes(query));
    }
    for (const group of groups) group.hidden = !group.querySelector("[data-product]:not([hidden])");
    document.querySelector<HTMLElement>(".directory-empty")!.hidden = products.some(item => !item.hidden);
    for (const choice of filters) choice.setAttribute("aria-pressed", String(choice.dataset.filter === selected));
  }
  filters.forEach(btn => btn.addEventListener("click", () => {
    selected = btn.dataset.filter || ""; apply();
  }));
  search.addEventListener("input", apply);
  window.addEventListener("pageshow", apply);
}
document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach(button => {
  button.addEventListener("click", async () => {
    const code = button.parentElement!.querySelector("code")!;
    try {
      await navigator.clipboard.writeText(code.textContent || "");
      button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      button.textContent = "Copy selection";
    }
  });
});

const setup = document.getElementById("connect-app");
if (setup) {
  import("./site/connect").then(mod => mod.mount(setup)).catch(() => {
    const link = document.createElement("a");
    link.className = "orbit-button";
    link.href = "https://accounts.admetos.org/connect";
    link.textContent = "Open setup in Accounts";
    setup.replaceChildren("Client setup could not load. ", link);
  });
}
if (document.getElementById("feature-control")) void import("./site/spotlight");
if (document.getElementById("developer-cube")) void import("./site/cube");
// Help filtering stays entirely inside the page. No account identifiers, search
// terms or selected permissions go into telemetry or the public URL.
const help = document.querySelector<HTMLInputElement>(".help-question input");
if (help) {
  const topics = Array.from(document.querySelectorAll<HTMLElement>(".help-answers section"));
  const answers = Array.from(document.querySelectorAll<HTMLDetailsElement>(".help-answers details"));
  const status = document.querySelector<HTMLElement>(".help-status")!;
  const applyHelp = () => {
    const query = help.value.trim().toLowerCase();
    const parts = query.split(/\s+/);
    for (const answer of answers) {
      const content = [answer.parentElement?.querySelector("h2")?.textContent, answer.textContent].join(" ").toLowerCase();
      answer.hidden = !parts.every(part => content.includes(part));
    }
    for (const topic of topics) topic.hidden = !topic.querySelector("details:not([hidden])");
    const count = answers.filter(a => !a.hidden).length;
    status.hidden = !query;
    status.textContent = count ? count + (count === 1 ? " answer" : " answers") : "No match. Try a shorter search or choose a topic.";
  };
  function revealHelp() {
    const focus = [...topics, ...answers].find(item => "#" + item.id === location.hash);
    if (!focus) return;
    help!.value = ""; applyHelp();
    if (focus instanceof HTMLDetailsElement) focus.open = true;
    focus.scrollIntoView({ block: "start" });
  }
  help.addEventListener("input", applyHelp);
  window.addEventListener("hashchange", revealHelp);
  for (const link of document.querySelectorAll<HTMLAnchorElement>(".help-grid nav a")) {
    link.addEventListener("click", () => { help.value = ""; applyHelp(); });
  }
  applyHelp();
  revealHelp();
}
const room = document.querySelector<HTMLElement>("[data-product-room]");
if (room) void import("./products/mount").then(page => page.mount(room)).catch(() => {
  // Keep the published introduction, destination links and connection details.
  const note = document.createElement("p");
  note.textContent = "The local tools couldn’t open. Use the product link above or reload to try again.";
  room.append(note);
});
