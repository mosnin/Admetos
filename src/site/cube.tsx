import { createRoot } from "react-dom/client";
import AsciiWake from "../../platform/apps/web/src/apollo/bencho/ascii-wake";

createRoot(document.getElementById("developer-cube")!).render(<AsciiWake size={8} reach={42}/>);
