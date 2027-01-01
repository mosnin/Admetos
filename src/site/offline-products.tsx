import { lazy, Suspense, useState } from "react";
import { ArrowUpRight, ChevronRight, Search } from "lucide-react";
import titles from "../../platform/apps/web/src/products/titles.json" with { type: "json" };
import mark from "../../platform/apps/accounts/public/brand-mark-96.png";
import { BrandLogo } from "../../platform/apps/web/src/components/brand-logo";
import { ProductDestination, type SetupLinkProps } from "../../platform/apps/web/src/products/destination";
import { roomFor } from "../../platform/apps/web/src/products/catalog";
import { Direct } from "../../platform/apps/web/src/products/actions";
import { brand } from "../../platform/packages/site-kit/src/ecosystem";

const actions = Object.entries(titles).map(([id,title]) => {
  const load = roomFor(id)!;
  return { id, title, label: brand(id).name, View: lazy(async () => ({ default: await load() })) };
});

// Open the selection in a fresh copy of this same file. No draft, credentials,
// workspace identity or previous setup selections cross between these tabs.
function SetupLink({ query, ...rest }: SetupLinkProps) {
  const link = new URL(location.href);
  link.search = query;
  link.hash = "";
  return <a {...rest} href={link.href} target="_blank" rel="noopener noreferrer" title="Open setup in a new tab"/>;
}

export function OfflineProducts() {
  const [active, show] = useState(actions[0]!.id);
  const [opened, keep] = useState([active]);
  const [term, search] = useState("");
  function select(id: string) {
    if (!opened.includes(id)) keep(old => [...old, id]);
    show(id);
  }
  const matching = actions.filter(a => [a.label,a.title].join(" ").toLowerCase().includes(term.trim().toLowerCase()));
  return <div className="local-products">
    <div className="local-intro">
      <h1>Work offline</h1>
      <p>Switch between products without losing your place. Copy or save your work before closing this file.
        Nothing is sent to a workspace.</p>
    </div>
    <nav className="local-picker" aria-label="Product actions">
      <label><Search size={17}/><input type="search" className="orbit-field" autoComplete="off" placeholder="Find an action"
        aria-label="Find an action" value={term} onChange={e => search(e.target.value)}/></label>
      {matching.map(({id,title,label}) => <button key={id} type="button" aria-pressed={active===id} onClick={() => select(id)}>
        <BrandLogo brand={id} size={35}/><span><strong>{label}</strong><small>{title}</small></span><ChevronRight size={15}/>
      </button>)}
      {!matching.length && <p role="status">No match. Try “demo” or “decision”.</p>}
    </nav>
    <div className="local-choice">
      <label>Choose a product
        <select className="orbit-field" value={active} onChange={e => select(e.target.value)}>
          {actions.map(({id,title,label}) => <option key={id} value={id}>{label} · {title}</option>)}
        </select>
      </label>
    </div>
    <ProductDestination.Provider value={{workspace:false, localArtwork:mark, access:"https://accounts.admetos.org/connect", SetupLink}}>
      <div className="local-desk">
        {actions.map(({id, View, label}) => opened.includes(id) && <div key={id} hidden={active!==id}>
          <div className="local-identity"><BrandLogo brand={id} size={37}/><strong>{label}</strong>
            {["clusters","cadre","govern"].includes(id) && <small>Setup opens in a new tab<ArrowUpRight size={14}/></small>}
          </div>
          <div className="product-room">
            <Suspense fallback={<p>Opening {label}…</p>}><View/></Suspense>
          </div>
          {id==="companyos" && <div className="local-direct" id="direct">
            <h3>Connect directly to Company OS</h3>
            <Direct id="companyos"/>
          </div>}
        </div>)}
      </div>
    </ProductDestination.Provider>
  </div>;
}
