/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */

// Apollo Design · Bencho Dock response curve, applied to real product links.
const tray = document.querySelector<HTMLElement>(".shelf-rail");
const reduced = matchMedia("(prefers-reduced-motion:reduce)");
if (tray) {
  const items = [...tray.querySelectorAll("a")];
  function focusDock(at:number) {
    items.forEach((el,i) => {
      const d = Math.abs(i-at);
      const f = at < 0 || reduced.matches || d>2 ? 0 : (1+Math.cos(Math.PI*d/3))/2;
      el.style.setProperty("--dock-size", String(1+.24*f));
      el.style.setProperty("--dock-lift", (-6*f)+"px");
    });
  }
  items.forEach((el,i)=>{
    el.addEventListener("pointerenter",e=>{if(e.pointerType==="mouse") focusDock(i)});
    el.addEventListener("focus",()=>focusDock(i));
  });
  tray.addEventListener("pointerleave",()=>focusDock(-1));
  tray.addEventListener("focusout",()=>focusDock(-1));
}

const menus = document.querySelectorAll<HTMLDetailsElement>(".mast details");
document.addEventListener("keydown",e=>{
  if(e.key === "Escape") for(const menu of menus) if(menu.open) {
    menu.open=false;
    menu.querySelector("summary")?.focus();
  }
});
for(const event of ["pointerdown","focusin","click"]) document.addEventListener(event,e=>{
  const target = e.target;
  if (!(target instanceof Element)) return;
  for (const menu of menus) if (menu.open && (!menu.contains(target) || target.closest("a"))) menu.open=false;
});
const themeButton=document.querySelector<HTMLButtonElement>("[data-theme-switch]");
if(themeButton) {
  themeButton.hidden=false;
  const dark = ()=> getComputedStyle(document.documentElement).colorScheme==="dark"
    || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme:dark)").matches);
  function updateLabel() {
    themeButton!.querySelector("span")!.textContent = dark()?"Light mode":"Dark mode";
  }
  themeButton.onclick=()=>{
    const theme=dark()?"light":"dark";
    document.documentElement.dataset.theme=theme;
    try { localStorage.setItem("admetos.theme",theme); } catch {}
    updateLabel();
  };
  updateLabel();
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change",updateLabel);
}

for(const root of document.querySelectorAll<HTMLElement>(".directory")) {
  const search=root.querySelector<HTMLInputElement>('input[type="search"]')!;
  const categories=[...root.querySelectorAll<HTMLAnchorElement>("[data-filter]")];
  const groups=[...root.querySelectorAll<HTMLElement>(".directory-group")];
  const results=root.querySelector<HTMLElement>(".results")!;
  const empty=root.querySelector<HTMLElement>(".no-results")!;
  search.parentElement!.hidden=false;
  let current="all";
  function apply() {
    const q=search.value.trim().toLowerCase();
    let shown=0;
    for (const item of categories) item.setAttribute("aria-current",String(item.dataset.filter===current));
    for (const group of groups) {
      let n=0;
      for (const product of group.querySelectorAll<HTMLElement>("[data-product]")) {
        const searchable = [product.textContent, product.dataset.product, group.dataset.category].join(" ").toLowerCase();
        const matches = (current==="all" || current===group.dataset.category) && q.split(/\s+/).every(part=>searchable.includes(part));
        product.hidden=!matches;
        if(matches) n++;
      }
      group.querySelector("h2 span")!.textContent=String(n);
      group.hidden=!n;
      shown+=n;
    }
    results.hidden=!q;
    results.textContent=shown===1?"1 product found":shown+" products found";
    empty.hidden=shown>0;
  }
  function fromUrl() {
    const id=location.hash.slice(1);
    current=categories.some(a=>a.dataset.filter===id)?id:"all";
    search.value=new URL(location.href).searchParams.get("q")??"";
    apply();
  }
  function update() {
    const url=new URL(location.href);
    if (search.value.trim()) url.searchParams.set("q",search.value);
    else url.searchParams.delete("q");
    url.hash=current==="all"?"":current;
    history.replaceState(null,"",url);
    apply();
  }
  search.oninput=update;
  for (const category of categories) category.onclick=e=>{
    if(e.metaKey||e.ctrlKey||e.altKey||e.shiftKey) return;
    e.preventDefault();
    current=category.dataset.filter!;
    update();
  };
  root.querySelector<HTMLButtonElement>("[data-reset]")!.onclick=()=>{
    search.value="";current="all";update();search.focus();
  };
  addEventListener("hashchange",fromUrl);
  fromUrl();
}

for (const root of document.querySelectorAll<HTMLElement>(".connector")) {
  const buttons=root.querySelectorAll<HTMLButtonElement>("[data-client-button]");
  const status=root.querySelector<HTMLElement>("[role=status]")!;
  const hint=root.querySelector<HTMLElement>("[data-client-help]")!;
  const help:Record<string,string>={
    claude:"Run the command in a terminal with Claude Code installed. Sign in when prompted.",
    codex:"Run the command with the Codex CLI. Complete sign-in if your client asks for access.",
    grok:"Use the tools entry in a server-side xAI API request. Keep credentials out of the browser.",
  };
  function choose(name:string) {
    for (const b of buttons) b.setAttribute("aria-pressed",String(name===b.dataset.clientButton));
    for (const line of root.querySelectorAll<HTMLElement>("[data-client]")) line.hidden=line.dataset.client!==name;
    hint.textContent=help[name];status.textContent="";
  }
  root.querySelector<HTMLElement>(".control-tray")!.hidden=false;
  root.querySelectorAll<HTMLElement>(".static-client").forEach(p=>p.hidden=true);
  buttons.forEach(b=>b.onclick=()=>choose(b.dataset.clientButton!));
  choose("claude");
  for (const b of root.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    b.hidden=false;
    const code=b.parentElement!.querySelector("code")!;
    b.onclick=async()=>{
      try {
        await navigator.clipboard.writeText(code.textContent||"");
        status.textContent="Copied to clipboard.";
      } catch {
        const sel=window.getSelection(), range=document.createRange();
        range.selectNodeContents(code);
        sel?.removeAllRanges(); sel?.addRange(range);
        status.textContent="Select the configuration and copy it manually.";
      }
    };
  }
}

const form=document.querySelector<HTMLFormElement>("[data-contact]");
if (form) {
  form.hidden=false;
  const select=form.querySelector("select")!, topic=new URL(location.href).searchParams.get("topic");
  if(topic && [...select.options].some(o=>o.value===topic)) select.value=topic;
  form.onsubmit=e=>{
    e.preventDefault();
    const data=new FormData(form);
    const subject=select.selectedOptions[0].textContent||"Admetos";
    const from=[data.get("name"),data.get("company")].filter(Boolean).join(", ");
    const text=String(data.get("message")).trim()+"\n\n"+from;
    form.querySelector("[role=status]")!.textContent="If no email app opens, write to hello@admetos.org.";
    location.href="mailto:hello@admetos.org?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(text);
  };
}

// Leave a finished, static mark until the interactive canvas is ready.
const fields=document.querySelectorAll<HTMLElement>("[data-particles]");
if (fields.length) import("./particles").then(({mount})=>fields.forEach(mount)).catch(()=>{});
for(const scene of document.querySelectorAll<HTMLElement>(".orbit-stage")) {
  if (reduced.matches || !("IntersectionObserver" in window)) continue;
  const observer=new IntersectionObserver(entries=>{
    if (!entries[0].isIntersecting || document.hidden) return;
    scene.dataset.motion="playing";
    observer.disconnect();
  },{threshold:.3});
  observer.observe(scene);
}
