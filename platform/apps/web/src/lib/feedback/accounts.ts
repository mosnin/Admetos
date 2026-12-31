import { WebHaptics } from "web-haptics";
import { installFeedback } from "./events";

// The same links remain visible without JS. On compact screens the native
// popover adds light dismissal, Escape and focus return to the Menu button.
const menu = document.getElementById("ad-menu");
if (menu && "showPopover" in menu) {
  const compact = matchMedia("(max-width: 950px)");
  const adapt = () => {
    if (compact.matches) menu.popover = "auto";
    else menu.removeAttribute("popover");
  };
  adapt();
  compact.addEventListener("change", adapt);
  const here = location.pathname.replace(/\/$/, "");
  for (const a of menu.querySelectorAll<HTMLAnchorElement>('[role="navigation"] a')) {
    if (a.pathname === here) a.setAttribute("aria-current", "page");
  }
}
const touch = new WebHaptics({debug:false});
installFeedback(touch);
