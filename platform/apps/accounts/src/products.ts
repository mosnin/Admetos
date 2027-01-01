import { DRIVE_APP_SCOPE, SCOPES } from "@admetos/contracts";
import { orbit, orbitLinks } from "./orbit.js";
import registry from "../../../packages/site-kit/ecosystem.json";
import { shell } from "./dashboard.js";
import type { Db } from "./org.js";
import { availableProducts, findApp, listInstallations } from "./installations.js";
import { esc } from "./pages.js";
import { emptyState, panel, primaryLink, row, rows, segmented, stateWord, view } from "./ui.js";

export interface WorkspaceView {
  person?: { name: string; email: string };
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
  ...registry.brands.filter(b => b.id !== "admetos"),
  ...(registry.brands.some(b => b.id === orbit.id) ? [] : [orbit]),
  { id:"poggle", name:"Poggle", tagline:"Verify agent runs and review the evidence behind them.", category:"Infrastructure", domain:"poggle.admetos.si" },
  { id:"sulphur", name:"Sulphur", tagline:"Design interfaces on a shared canvas and compare variations.", category:"Applications", domain:null },
];

export function productPath(id:string, slug:string) {
  return "/dashboard/products/" + encodeURIComponent(id) + "?org=" + encodeURIComponent(slug);
}

// A public link has no workspace. Ask before choosing which workspace to open.
export async function chooseProductWorkspace(db:Db, id:string, spaces:WorkspaceView["space"][], owner:boolean, person?: WorkspaceView["person"]) {
  const product = catalog.find(p => p.id === id);
  if (!product) return shell("Products",emptyState("Product not found",primaryLink("All products","/dashboard/products")),{owner,status:404});
  const active = await db.findMany<{organizationId:string}>({
    model:"appInstallation",
    select:["organizationId"],
    where:[
      {field:"organizationId",operator:"in",value:spaces.map(s=>s.id)},
      {field:"appId",value:id},
      {field:"status",value:"active"},
    ],
    limit:spaces.length,
  });
  const connected = new Set(active.map(i=>i.organizationId));
  const choices = spaces.slice().sort((a,b)=>Number(connected.has(b.id))-Number(connected.has(a.id))).map(s =>
    row({title:s.name,href:productPath(id,s.slug),metaHtml:[s.personal?"Personal":"Shared"],
      valueHtml:connected.has(s.id)?stateWord("Connected","good"):stateWord("Check access")})
  );
  return shell(product.name,view({
    title:product.name,answer:"Choose a workspace to open the product or review its permissions.",stack:true,
    back:{label:"Products",href:"/dashboard/products"},
    bodyHtml:panel({id:"spaces",label:"Your workspaces",bodyHtml:rows(choices.join(""))}),
  }),{owner,current:"products",...(person ? {person} : {})});
}

/** Only an installed first-party Scalar can receive a workspace hint. The
 * destination is the published Scalar web origin, independent of metadata.
 * Scalar verifies the signed organization claim at the OAuth callback. */
async function scalarLinks(db:Db, space:WorkspaceView["space"], installed:boolean) {
  const client = installed ? await findApp(db,"scalar") : undefined;
  const launchable = client?.firstParty && client.mcpUrl === "https://www.tryscalar.xyz/api/mcp/mcp" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(space.id);
  const entry = (redirect_url:string) => "https://www.tryscalar.xyz/api/auth/admetos/login?" +
    new URLSearchParams({org_hint:space.id,redirect_url});
  const launch = launchable ? primaryLink("Open Sales desk",entry("/sales")) : "";
  const agent = launchable ? row({
    title:"Review agent access", href:entry("/settings?tab=agent"),
    metaHtml:["Workspace keys, permissions and call history"],
  }) : "";
  const details = panel({id:"sales",label:"Scalar",bodyHtml:rows(agent + row({
    title:"Scalar documentation", href:"https://docs.admetos.si/#product/scalar",
  }))});
  return {launch,details};
}

export async function productPage({ db, space, owner, person, manager, picker, hasPoggle, signInSetup }: WorkspaceView, id?:string, category?:string) {
  const installed = await listInstallations(db,space.id);
  const active = new Map(installed.map(i => [i.appId,i]));
  const org = encodeURIComponent(space.slug);
  const base = "/dashboard/products";
  const back = base + "?org=" + org;
  const appFiles = "/dashboard/files?" + new URLSearchParams({ workspace: space.id, view: "apps" });
  const accessLabel = manager ? "Manage access" : "View access";
  const manage = "/orgs/" + org + "#apps";
  const options = { owner, current:"products", org:space.slug, orgName:space.name, ...(person ? {person} : {}) };
  if (id) {
    const product = catalog.find(p => p.id === id);
    const install = active.get(id);
    // Private installations are managed in their workspace. They have no
    // public product page or implied first-party status.
    if (!product && install) return new Response(null, {
      status:302, headers: { Location:manage, "Cache-Control":"private, no-store" },
    });
    if (!product) return shell("Products",emptyState("Product not found",primaryLink("All products",back)),{ ...options, status:404 });
    const scalar = id === "scalar" ? await scalarLinks(db,space,!!install) : undefined;
    const research = id === orbit.id ? await orbitLinks(db, space.id, !!install) : undefined;
    const context = id === "poggle" && hasPoggle ? base + "/poggle?org=" + org + "&view=context" : "";
    const launch = research?.launch || scalar?.launch || (context ? primaryLink("Open build context",context) : "");
    const review = "/install?app=" + encodeURIComponent(id) + "&org=" + org + "&from=product";
    const website = product.domain ? "https://" + product.domain : "";
    const registered = !install && manager ? await findApp(db,id) : undefined;
    const connection = row({
      title:space.name, valueHtml:stateWord(install ? "Connected" : "Not connected",install ? "good" : "neutral"),
      metaHtml:[launch ? accessLabel : install ? "Review the permissions granted in this workspace." :
        registered ? "Review the permissions this product requests before connecting." :
        manager ? "Installation is unavailable until the product is registered." : "A workspace administrator manages product access."],
      ...(install ? { href:manage } : registered ? { href:review } : {}),
    });
    const scopeList = install?.scopes.map(scope => row({ title:SCOPES[scope] ?? scope,metaHtml:[esc(scope)] })).join("");
    const links = (install?.scopes.includes(DRIVE_APP_SCOPE)
      ? row({ title:"App files", href:appFiles, metaHtml:["See attachments in this workspace and review access to your originals."] })
      : "") + (context ? row({title:"Private build context",href:context,metaHtml:["Search your snapshot or download a copy for Poggle."]}) : "") +
      (website && (launch || registered) ? row({title:"Visit " + product.name, href:website, metaHtml:[esc(product.domain!)]}) : "") +
      (signInSetup ? row({title:"Application sign in",href:signInSetup,metaHtml:["Review platform settings"]}) : "") +
      row({title:"View workspace activity",href:"/dashboard/activity?org="+org}) +
      row({title:"Review approvals",href:"/dashboard/approvals?org="+org});
    return shell(product.name,view({
      title:product.name,  answer:product.tagline, back:{label:"Products",href:back}, wide:true, stack:true,
      actionHtml:launch || (registered ? primaryLink("Review installation",review)
        : website ? primaryLink("Visit " + product.name,website)
        : install ? primaryLink(accessLabel,manage) : ""),
      bodyHtml:picker + panel({id:"access",label:"Workspace access",bodyHtml:rows(connection)}) +
        (research?.panel ?? "") + (scalar?.details ?? "") +
        (scopeList ? panel({id:"permissions",label:"Granted permissions",bodyHtml:rows(scopeList)}) : "") +
        panel({id:"links",label:"Explore",bodyHtml:rows(links)}),
    }),options);
  }

  const available = manager ? await availableProducts(db,catalog.map(p=>p.id).filter(id=>!active.has(id))) : new Set<string>();
  const rank = (id:string)=>active.has(id) ? 2 : available.has(id) ? 1 : 0;
  const categories = ["All",...(available.size ? ["Available"] : []),"Workspaces","Applications","Infrastructure","Connected"];
  const selected = categories.find(c => c.toLowerCase() === category) ?? "All";
  const matches = (p: typeof catalog[number]) => selected === "All" || (selected === "Connected" ? active.has(p.id) : selected === "Available" ? available.has(p.id) : p.category === selected);
  const cards = catalog.filter(matches)
    .sort((a, b) => rank(b.id) - rank(a.id) || a.name.localeCompare(b.name))
    .map(p => `<a class="product" data-installed="${active.has(p.id)}" data-product="${esc(p.id)}" data-category="${esc(p.category)}" data-available="${available.has(p.id)}" href="${base}/${esc(p.id)}?org=${org}">
    <span class="product-info"><strong>${esc(p.name)}</strong><span>${esc(p.tagline)}</span></span>
    <span class="product-meta">${active.has(p.id) ? stateWord("Connected","good") : available.has(p.id) ? stateWord("Ready to connect","accent") : esc(p.category)}</span></a>`).join("");
  const other = installed.filter(i => !catalog.some(b => b.id === i.appId));
  const extras = other.length && (selected === "All" || selected === "Connected") ?
    panel({id:"other",label:"Other connected apps",bodyHtml:rows(other.map(i=>row({title:i.appId,href:manage})).join(""))}) : "";
  return shell("Products",view({title:"Products",wide:true,stack:true,answer:space.name + " · " + installed.length + " connected",
    actionHtml:primaryLink(accessLabel,manage),
    bodyHtml:picker + (installed.some(i => i.scopes.includes(DRIVE_APP_SCOPE))
      ? rows(row({ title:"App files", href:appFiles, metaHtml:["See attachments and review connected apps."] })) : "") +
      '<div class="catalog-filters">' + segmented(categories.map(label=>({label,href:back+"&category="+label.toLowerCase(),current:label===selected})),"Product categories") + `<label class="product-search" hidden>Find a product<input type="search" placeholder="Search products" autocomplete="off" aria-controls="product-list"></label></div>` +
      (cards ? `<div class="product-grid" id="product-list">${cards}</div><p class="product-results" role="status" hidden></p>` : extras ? "" : emptyState("No products connected yet",primaryLink("Browse all products",back))) + extras,
  }),options);
}
