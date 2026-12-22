import { feedbackSettings, saveFeedback } from "../theme";
import { checkout01, checkout02, clothTouch, deepThink, ripple, silence, sunrise, tapePeel, trashDrop } from "./sounds.js";

const voices = { clothTouch, ripple, trashDrop, sunrise, deepThink, checkout01, checkout02, tapePeel };
type Cue = keyof typeof voices;
export type Touch = {
  trigger: (pattern: {duration:number}[], options:{intensity:number}) => Promise<void> | undefined;
  cancel: () => void;
};
export const taps = { light: { duration:15, intensity:.4 }, medium: { duration:25, intensity:.7 } };
export function pulse(touch: Touch, strength: keyof typeof taps) {
  const {duration, intensity} = taps[strength];
  try { void touch.trigger([{duration}],{intensity})?.catch(()=>{}); } catch { /* optional hardware */ }
}

export function actionOf(control: HTMLElement): Cue | undefined {
  const key = control.dataset.sample || control.dataset.cue;
  if (key && Object.hasOwn(voices,key)) return key as Cue;
  if (control instanceof HTMLAnchorElement) {
    if (control.hasAttribute("download") || (control.target && control.target !== "_self") || control.origin !== location.origin) return;
    return control.pathname !== location.pathname || control.search !== location.search ? "tapePeel" : undefined;
  }
  if (control instanceof HTMLButtonElement && control.form && control.type === "submit") return;
  if (control.matches("[data-destructive]")) return "trashDrop";
  if (control.matches('button,summary,[role="button"]')) return "clothTouch";
}

function submitCue(form: HTMLFormElement, button: HTMLElement | null): Cue | undefined {
  const path = form.getAttribute("action") || "";
  if (form.querySelector<HTMLSelectElement>('select[name="action"]')?.value === "restore") return "clothTouch";
  if (button?.matches('[data-destructive],[value="revoked"]') ||
      /\/(remove|revoke|delete|disconnect|sessions\/end|account\/delete\/confirm)$/.test(path) && path !== "/account/delete")
    return "trashDrop";
  if (button?.matches('[data-cue]')) return actionOf(button);
  return button ? "clothTouch" : undefined;
}

export function installFeedback(touch: Touch) {
  const life = new AbortController();
  const listen = { capture:true, signal:life.signal };
  const panel = document.querySelector<HTMLElement>("#feedback[data-feedback-panel],section#feedback");
  let prefs = feedbackSettings();
  let last = -Infinity, lastAlert = -Infinity, interacted = false;
  const vibrate = (strength: keyof typeof taps) => {
    if (prefs.touch && window.matchMedia?.("(any-pointer: coarse)").matches) pulse(touch,strength);
  };
  function play(key: Cue, sample = false) {
    const time = performance.now();
    if (document.hidden || !interacted || (!sample && time-last < 85 && key !== "deepThink")) return;
    if (!sample && key === "deepThink" && time-lastAlert < 1500) return;
    if (key === "deepThink") lastAlert = time;
    last = time;
    if (prefs.sound) voices[key]({ volume:prefs.volume/100 });
    if (!sample && key !== "deepThink") vibrate(key === "trashDrop" || key === "ripple" ? "medium" : "light");
  }
  function render() {
    if (!panel) return;
    panel.hidden = false;
    for (const key of ["sound","touch"] as const) {
      const toggle = panel.querySelector<HTMLButtonElement>(`[data-setting="${key}"]`)!;
      toggle.setAttribute("aria-checked",String(prefs[key]));
      toggle.textContent = prefs[key] ? "On" : "Off";
    }
    panel.querySelector("output")!.value = prefs.volume + "%";
    panel.querySelector<HTMLButtonElement>('[data-setting="up"]')!.disabled = !prefs.sound || prefs.volume >= 100;
    panel.querySelector<HTMLButtonElement>('[data-setting="down"]')!.disabled = !prefs.sound || prefs.volume <= 10;
    panel.querySelectorAll<HTMLButtonElement>("[data-sample]").forEach(btn => btn.disabled = !prefs.sound);
  }
  function change(key: string) {
    if (key === "sound" || key === "touch") prefs[key] = !prefs[key];
    else if (key === "up" || key === "down") prefs.volume = Math.min(100, Math.max(10,prefs.volume + (key === "up" ? 10 : -10)));
    else return;
    if (!saveFeedback(prefs)) {
      const note = panel?.querySelector("[data-preference-note]");
      if (note) note.textContent = "Browser storage is off. Changes apply until you leave this page.";
    }
    if (!prefs.sound) silence();
    if (!prefs.touch) touch.cancel();
    render();
    play(key === "up" ? "checkout01" : key === "down" ? "checkout02" : "ripple");
  }

  window.addEventListener("storage", () => {
    prefs = feedbackSettings();
    if (!prefs.sound) silence();
    render();
  }, listen);
  window.addEventListener("pageshow", event => {
    if (event.persisted) { prefs = feedbackSettings(); render(); }
  }, listen);
  document.addEventListener("click", e => {
    if (!e.isTrusted || e.defaultPrevented || e.button || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || !(e.target instanceof Element)) return;
    const el = e.target.closest<HTMLElement>("button,summary,a[href],[data-cue],[role=button]");
    if (!el || el.closest(':disabled,[aria-disabled=true],[inert],[data-silent]')) return;
    interacted = true;
    if (el.dataset.setting && panel?.contains(el)) { change(el.dataset.setting); return; }
    const key = actionOf(el);
    if (key) play(key,!!el.dataset.sample);
  }, listen);
  document.addEventListener("submit", e => {
    if (!e.isTrusted || !(e.target instanceof HTMLFormElement) || e.target.matches("[data-silent]")) return;
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    interacted = true;
    const key = submitCue(e.target,e.submitter);
    if (key) play(key);
  },listen);
  document.addEventListener("invalid", e => {
    if (e.isTrusted && navigator.userActivation?.isActive) { interacted = true; play("deepThink"); }
  },listen);
  // Only alert elements becoming visible after an interaction. Do not copy their text.
  const observer = new MutationObserver(changes => {
    if (!interacted) return;
    for (const change of changes) {
      for (const node of change.addedNodes) {
        const el = node instanceof Element ? node : node.parentElement;
        const alert = el?.closest('[role="alert"]') ?? el?.querySelector('[role="alert"]');
        if (alert?.isConnected && alert.getClientRects().length && !alert.closest('[aria-hidden=true],[inert]')) {
          play("deepThink");
          return;
        }
      }
    }
  });
  observer.observe(document.body,{ childList:true,subtree:true });
  render();
  return () => { observer.disconnect(); life.abort(); silence(); };
}
