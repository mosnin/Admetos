import { WebHaptics } from "web-haptics";
import { installFeedback } from "./events";
import { motionAllowed, positionOf } from "./geometry";

const touch = new WebHaptics({debug:false});
installFeedback(touch);
const waveFile = "/assets/signup-wave.js";
const welcome = document.querySelector<HTMLFormElement>('form[action="/welcome"]');
const preview = document.querySelector<HTMLAnchorElement>("[data-preview]");

if (welcome || preview) {
  if (motionAllowed()) {
    // Warm the same origin module without starting a renderer on the form.
    const hint = document.createElement("link");
    hint.rel = "modulepreload";
    hint.href = waveFile;
    document.head.append(hint);
  } else if (preview) {
    preview.textContent = "Open dashboard";
    preview.title = "The wave is off when Reduce Motion is on.";
  }
}
welcome?.addEventListener("submit", e => {
  welcome.querySelector('input[name="entrance"]')?.remove();
  const button = e.submitter || welcome.querySelector("button");
  if (!button || !motionAllowed()) return;
  const field = document.createElement("input");
  field.type = "hidden"; field.name = "entrance"; field.value = positionOf(button);
  welcome.append(field);
});
preview?.addEventListener("click", e => {
  if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  preview.hash = motionAllowed() ? "arrival=" + positionOf(preview) : "";
});

if (document.body.hasAttribute("data-overview") && location.hash.startsWith("#arrival=")) {
  const rect = location.hash.slice(9);
  history.replaceState(history.state,"",location.pathname + location.search);
  const start = performance.now();
  if (motionAllowed() && performance.getEntriesByType("navigation").every(n => (n as PerformanceNavigationTiming).type === "navigate"))
    void import(/* @vite-ignore */ waveFile).then(({showArrival}) => {
      if (performance.now()-start < 1200 && !navigator.userActivation?.isActive) showArrival(rect,true);
    }).catch(()=>{}); // Page is already usable if the optional bundle fails.
}
