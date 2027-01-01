import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Moon, Sun } from "lucide-react";
import mark from "../../platform/apps/accounts/public/brand-mark-96.png";
import "../../platform/packages/site-kit/apollo.css";
import { ConnectCenter } from "../../platform/apps/web/src/apollo/ConnectCenter";
import { SegmentedControl } from "../../platform/apps/web/src/apollo/components/SegmentedControl";
import { OfflineProducts } from "./offline-products";
import "./offline.css";

const query = new URLSearchParams(location.search);

function PortableSetup() {
  const [page, select] = useState<"connect" | "products">("connect");
  const [opened, remember] = useState(false);
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const theme = dark ? "Switch to light mode" : "Switch to dark mode";
  function change() {
    document.documentElement.dataset.theme = dark ? "light" : "dark";
    setDark(!dark);
  }
  return <>
    <header className="local-top">
      <div><img width="38" height="38" src={mark} alt=""/><strong>Admetos</strong>
        <span>Offline</span>
        <SegmentedControl label="Offline activities" value={page}
          options={[{value:"connect",label:"Connect"},{value:"products",label:"Products"}]}
          onChange={value => { if (value==="products") remember(true); select(value); }}/>
        <button className="orbit-button" type="button" data-variant="ghost" data-icon
          aria-label={theme} title={theme} onClick={change}>{dark ? <Sun/> : <Moon/>}</button>
      </div>
    </header>
    <main>
      <div hidden={page!=="connect"}>
        <ConnectCenter offline entry={query.get("view")} app={query.get("app")} task={query.get("task")}
          tool={query.get("tool")} initialGuides={query.getAll("guide")}/>
      </div>
      {opened && <div hidden={page!=="products"}><OfflineProducts/></div>}
    </main>
  </>;
}

createRoot(document.getElementById("setup")!).render(<PortableSetup/>);
