import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Moon, Sun } from "lucide-react";
import mark from "../../platform/apps/accounts/public/brand-mark-96.png";
import "../../platform/packages/site-kit/apollo.css";
import { ConnectCenter } from "../../platform/apps/web/src/apollo/ConnectCenter";
import "./offline.css";

function PortableSetup() {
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
        <button className="orbit-button" type="button" data-variant="ghost" data-icon
          aria-label={theme} title={theme} onClick={change}>{dark ? <Sun/> : <Moon/>}</button>
      </div>
    </header>
    <main>
      <ConnectCenter offline/>
    </main>
  </>;
}

createRoot(document.getElementById("setup")!).render(<PortableSetup/>);
