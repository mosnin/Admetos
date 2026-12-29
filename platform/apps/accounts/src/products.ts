import registry from "../../../packages/site-kit/ecosystem.json";
import { shell } from "./dashboard.js";
import { preview, scalarPath, type ScalarSite } from "./scalar-site.js";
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
  scalarDestination?:ScalarSite;
}

// The catalog describes products. Installation comes exclusively from the workspace.
export const catalog = [
  ...registry.brands.filter(b => b.id !== "admetos").map(b => ({
    ...b, name:b.id === "overkill" ? "Heat Ray" : b.id === "pipes" ? "Fabric1" : b.name,
  })),
  { id:"poggle", name:"Poggle", tagline:"Verify agent runs and review the evidence behind them.", category:"Infrastructure", domain:null },
  { id:"sulphur", name:"Sulphur", tagline:"Design interfaces on a shared canvas and compare variations.", category:"Applications", domain:null },
];

/** Only an installed first-party Scalar can receive a workspace hint. The
 * destination is fixed by the issuer, independent of client metadata.
 * Scalar verifies the signed organization claim at the OAuth callback. */
async function scalarLinks(db:Db, space:WorkspaceView["space"], installed:boolean, site?:ScalarSite) {
  const client = installed ? await findApp(db,"scalar") : undefined;
  const launchable = site && client?.firstParty && client.mcpUrl === site+"/api/mcp/mcp";
  const entry = (redirect_url:string) => site+"/api/auth/admetos/login?" +
    new URLSearchParams({org_hint:space.id,redirect_url});
  const launch = launchable ? primaryLink("Open Sales desk",entry("/sales")) : "";
  const agent = launchable ? row({
    title:"Review agent access", href:entry("/settings?tab=agent"),
    metaHtml:["Workspace keys, permissions and call history"],
  }) : "";
  const details = panel({id:"sales",label:"Scalar",bodyHtml:rows(agent + row({
    title:"Scalar documentation", href:"https://docs.admetos.si/scalar/install",
  }))});
  return {launch,details};
}

export async function productPage({ db, space, owner, manager, picker, hasPoggle, signInSetup: setup, scalarDestination }: WorkspaceView, id?:string, category?:string) {
  const installed = await listInstallations(db,space.id);
  const active = new Map(installed.map(i => [i.appId,i]));
  const org = encodeURIComponent(space.slug);
  const base = "/dashboard/products";
  const back = base + "?org=" + org;
  const accessLabel = manager ? "Manage access" : "View access";
  const manage = "/orgs/" + org + "#apps";
  const options = { owner, current:"products", org:space.slug };
  if (id) {
    const match = catalog.find(p => p.id === id);
    const product = match && id === "scalar" && scalarDestination === preview
      ? {...match, name:"Scalar Preview", domain:new URL(preview).hostname} : match;
    const signInSetup = id === "scalar" ? undefined : setup;
    if (!product) return shell("Products",emptyState("Product not found",primaryLink("All products",back)),{ ...options, status:404 });
    const install = active.get(id);
    const scalar = id === "scalar" ? await scalarLinks(db,space,!!install,scalarDestination) : undefined;
    const registered = !install && manager ? await findApp(db,id) : undefined;
    const connection = row({
      title:space.name, valueHtml:stateWord(install ? "Connected" : "Not connected",install ? "good" : "neutral"),
      metaHtml:[scalar?.launch ? accessLabel : install ? "Review the permissions granted in this workspace." :
        registered ? "Review the permissions this product requests before connecting." :
        manager ? "Installation is unavailable until the product is registered." : "A workspace administrator manages product access."],
      ...(install ? { href:manage } : registered ? { href:"/install?app=" + encodeURIComponent(id) + "&org=" + org } : {}),
    });
    const scopeList = install?.scopes.map(scope => row({ title:scope })).join("");
    const links = (id === "poggle" && hasPoggle ? row({
      title:"Open build context", href:base + "/poggle?org=" + org + "&view=context",
      metaHtml:["Search your private snapshot or download it for Poggle. Live verification is separate."],
    }) : "") + (product.domain ? row({title:"Visit " + product.name, href:"https://" + product.domain, metaHtml:[esc(product.domain)]}) : "") +
      (signInSetup ? row({title:"Application sign in",href:signInSetup,metaHtml:["Review platform settings"]}) : "") +
      row({title:"View workspace activity",href:"/dashboard/activity?org="+org}) +
      row({title:"Review approvals",href:"/dashboard/approvals?org="+org});
    return shell(product.name,view({
      title:product.name, answer:product.tagline, back:{label:"Products",href:back}, wide:true, stack:true,
      actionHtml:scalar?.launch || (install ? primaryLink(accessLabel,manage) : registered ? primaryLink("Review installation","/install?app="+encodeURIComponent(id)+"&org="+org) : ""),
      bodyHtml:picker + panel({id:"access",label:"Workspace access",bodyHtml:rows(connection)}) +
        (scalar?.details ?? "") +
        (scalar && setup ? panel({id:"register-scalar",label:"Operator",bodyHtml:rows(row({
          title:"Review Scalar registration",href:scalarPath,metaHtml:["Check the release and tool permissions."],
        }))}) : "") +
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
