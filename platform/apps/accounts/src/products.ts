import registry from "../../../packages/site-kit/ecosystem.json";
import { shell } from "./dashboard.js";
import type { Db } from "./org.js";
import { findApp, listInstallations } from "./installations.js";
import { esc } from "./pages.js";
import { emptyState, panel, primaryLink, row, rows, segmented, stateWord, view } from "./ui.js";

export interface WorkspaceView {
  db: Db;
  space: { id:string; name:string; slug:string; personal:boolean };
  owner:boolean;
  manager:boolean;
  picker:string;
  hasPoggle?:boolean;
  signInSetup?:string;
}

// The catalog describes products. Installation comes exclusively from the workspace.
export const catalog = [
  ...registry.brands.filter(b => b.id !== "admetos").map(b => ({
    ...b, name:b.id === "overkill" ? "Heat Ray" : b.id === "pipes" ? "Fabric1" : b.name,
  })),
  { id:"poggle", name:"Poggle", tagline:"Plan projects, coordinate agents and verify results.", category:"Infrastructure", domain:"poggle.admetos.si" },
  { id:"sulphur", name:"Sulphur", tagline:"Design interfaces on a shared canvas and compare variations.", category:"Applications", domain:null },
];

export async function productPage({ db, space, owner, manager, picker, hasPoggle, signInSetup }: WorkspaceView, id?:string, category?:string) {
  const installed = await listInstallations(db,space.id);
  const active = new Map(installed.map(i => [i.appId,i]));
  const org = encodeURIComponent(space.slug);
  const base = "/dashboard/products";
  const back = base + "?org=" + org;
  const accessLabel = manager ? "Manage access" : "View access";
  const manage = "/orgs/" + org + "#apps";
  const options = { owner, current:"products", org:space.slug };
  if (id) {
    const product = catalog.find(p => p.id === id);
    if (!product) return shell("Products",emptyState("Product not found",primaryLink("All products",back)),{ ...options, status:404 });
    const install = active.get(id);
    const registered = !install && manager ? await findApp(db,id) : undefined;
    const connection = row({
      title:space.name, valueHtml:stateWord(install ? "Connected" : "Not connected",install ? "good" : "neutral"),
      metaHtml:[install ? "Review the permissions granted in this workspace." :
        registered ? "Review the permissions this product requests before connecting." :
        manager ? "Installation is unavailable until the product is registered." : "A workspace administrator manages product access."],
      ...(install ? { href:manage } : registered ? { href:"/install?app=" + encodeURIComponent(id) + "&org=" + org } : {}),
    });
    const scopeList = install?.scopes.map(scope => row({ title:scope })).join("");
    // An organization hint selects a workspace. Admetos still confirms membership
    // and the Poggle callback checks that the approved organization matches it.
    const openWorkspace = "https://poggle.admetos.si/auth/start?workspace=" + encodeURIComponent(space.id);
    const launch = id === "poggle" ? row({
      title:"Open Poggle workspace", href:openWorkspace, metaHtml:[esc(space.name), "Continue with Admetos"],
    }) + row({
      title:"Set up agents", href:openWorkspace + "&next=%2Fapp%2Fsettings%2Fagents",
      metaHtml:["Connect through MCP or use the client with a project grant."],
    }) + row({
      title:"Plan a mixed fleet", href:openWorkspace + "&next=%2Fapp%2Fsettings%2Fagents%3Ftab%3Dfleet",
      metaHtml:["Check skills and preview the first group of tasks."],
    }) + (manager ? row({
      title:"Poggle health", href:base + "/poggle?org=" + org + "&view=health",
      metaHtml:["Compare telemetry receipts and review workload, quality and usage."],
    }) + row({
      title:"Check service access", href:openWorkspace + "&next=%2Fapp%2Fsettings%2Factivation",
      metaHtml:["Review workspace installation, scopes and project grants."],
    }) : "") + row({
      title:"Poggle documentation", href:"https://docs.admetos.si/poggle",
    }) : product.domain ? row({title:"Visit " + product.name, href:"https://" + product.domain, metaHtml:[esc(product.domain)]}) : "";
    const links = launch + (id === "poggle" && hasPoggle ? row({
      title:"Open build context", href:base + "/poggle?org=" + org + "&view=context",
      metaHtml:["Search your private snapshot or download it for Poggle. Live verification is separate."],
    }) : "") +
      (signInSetup ? row({title:id==="poggle"?"Review Poggle service":"Application sign in",href:signInSetup,metaHtml:["Review platform settings"]}) : "") +
      row({title:"View workspace activity",href:"/dashboard/activity?org="+org}) +
      row({title:"Review approvals",href:"/dashboard/approvals?org="+org});
    return shell(product.name,view({
      title:product.name, answer:product.tagline, back:{label:"Products",href:back}, wide:true, stack:true,
      actionHtml:install ? primaryLink(accessLabel,manage) : registered ? primaryLink("Review installation","/install?app="+encodeURIComponent(id)+"&org="+org) : "",
      bodyHtml:picker + panel({id:"access",label:"Workspace access",bodyHtml:rows(connection)}) +
        (scopeList ? panel({id:"permissions",label:"Granted permissions",bodyHtml:rows(scopeList)}) : "") +
        panel({id:"links",label:"Explore",bodyHtml:rows(links)}),
    }),options);
  }

  const categories = ["All","Workspaces","Applications","Infrastructure","Connected"];
  const selected = categories.find(c => c.toLowerCase() === category) ?? "All";
  const matches = (p: typeof catalog[number]) => selected === "All" || (selected === "Connected" ? active.has(p.id) : p.category === selected);
  const cards = catalog.filter(matches).map(p => `<a class="product" href="${base}/${esc(p.id)}?org=${org}">
    <span class="product-mark" data-kind="${esc(p.category)}" aria-hidden="true">${esc(p.name.slice(0,1))}</span>
    <span class="product-info"><strong>${esc(p.name)}</strong><span>${esc(p.tagline)}</span></span>
    <span class="product-go" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="m6 3 5 5-5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
    <span class="product-meta">${active.has(p.id) ? stateWord("Connected","good") : esc(p.category)}</span></a>`).join("");
  const other = installed.filter(i => !catalog.some(b => b.id === i.appId));
  const extras = other.length && (selected === "All" || selected === "Connected") ?
    panel({id:"other",label:"Other connected apps",bodyHtml:rows(other.map(i=>row({title:i.appId,href:manage})).join(""))}) : "";
  return shell("Products",view({title:"Products",wide:true,stack:true,answer:space.name + " · " + installed.length + " connected",
    actionHtml:primaryLink(accessLabel,manage),
    bodyHtml:picker + segmented(categories.map(label=>({label,href:back+"&category="+label.toLowerCase(),current:label===selected})),"Product categories") +
      (cards ? `<div class="product-grid">${cards}</div>` : extras ? "" : emptyState("No products connected yet",primaryLink("Browse all products",back))) + extras,
  }),options);
}
