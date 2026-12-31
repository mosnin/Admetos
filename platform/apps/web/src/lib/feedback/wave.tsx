import { floorArt } from "../../../../../packages/site-kit/src/gradient-floor";
import { phase } from "./floor";
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DistortionWave, type DistortionWaveHandle, type Rect } from "distortion-waves";
import { canRenderWave, direction, motionAllowed, place } from "./geometry";

// Copy just the visible overview into a short lived, inert layer. The real page
// remains in charge of keyboard focus and navigation throughout the reveal.
function copyOverview(container: HTMLElement, native: boolean) {
  const shell = document.createElement("div");
  if (native) {
    shell.style.display = innerWidth > 950 ? "grid" : "block";
    shell.style.gridTemplateColumns = "232px minmax(0,1fr)";
    shell.style.minHeight = "100%";
  }
  const parts = native ? document.querySelectorAll("body > aside, body > main") : [document.getElementById("root")];
  for (const part of parts) {
    if (!part) continue;
    const copy = part.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("script,iframe,video,audio,object,embed,input,textarea,select,[contenteditable],[data-private]").forEach(node => node.remove());
    copy.querySelectorAll("[id],[name],[autofocus]").forEach(node => {
      node.removeAttribute("id"); node.removeAttribute("name"); node.removeAttribute("autofocus");
    });
    copy.removeAttribute("id");
    shell.append(copy);
  }
  container.replaceChildren(shell);
}

function Arrival({ source, native, finish }: { source: Rect; native: boolean; finish: () => void }) {
  const wave = useRef<DistortionWaveHandle>(null);
  const screen = useRef<HTMLDivElement>(null);
  const [floor] = useState(() => floorArt(phase()));
  const [ready, reveal] = useState(false);
  const dark = native ? matchMedia("(prefers-color-scheme: dark)").matches : document.documentElement.classList.contains("dark");
  const color = dark ? "#8bb6ff" : "#2563eb";
  const background = dark ? "#151619" : "#fafafa";
  const compact = innerWidth <= 660;
  useLayoutEffect(() => {
    if (!screen.current || !wave.current) return finish();
    copyOverview(screen.current, native);
    let alive = true;
    const timer = setTimeout(() => { if (alive) reveal(true); }, 270);
    wave.current.prepare().then(() => {
      clearTimeout(timer);
      if (alive) reveal(true);
    }, finish);
    return () => { alive = false; clearTimeout(timer); };
  }, [finish, native]);
  return (
    <DistortionWave ref={wave} revealed={ready} source={source} palette={color}
      type={direction(source,innerWidth,innerHeight)}
      live={false} prewarm={false} reducedMotion="system"
      resolution={Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(1_400_000 / (innerWidth*innerHeight)))}
      waveStyle={{ anticipation: .09, travel: .94, linger: .16, rimFade: .56, hairlineLinger: .08,
        hairlineFade: .55, particleLife: .69, amplitude: compact ? 11 : 15, lensWidth: compact ? 65 : 94,
        aberration: .17, blur: 5, rimWidth: compact ? 5 : 8, particleCount: compact ? 9 : 18 }}
      style={{ width:"100%", height:"100%", overflow:"hidden", background }}
      revealedContent={<div ref={screen} style={{ width:"100%",height:"100%",background,overflow:"hidden" }} />}
      onFinish={shown => { if (shown) finish(); }}>
      <div style={{ position:"relative", display:"grid", placeItems:"center", width:"100%", height:"100%", background,
        color: dark ? "#fafafc" : "#19191b", fontFamily:"Geist,system-ui,sans-serif" }}>
        <div className="ui-gf ui-gf-arrival" aria-hidden="true" data-dark={dark ? "" : undefined} dangerouslySetInnerHTML={{ __html:floor }} />
        <div style={{ position:"relative", textAlign:"center", fontSize:"clamp(22px,3vw,34px)", letterSpacing:"-.04em", fontWeight:510 }}>
          <svg width="52" height="52" viewBox="0 0 52 52" fill="none" style={{display:"block",margin:"0 auto 16px"}}>
            <circle cx="26" cy="26" r="25" fill={color} fillOpacity=".1"/>
            <path d="m16 26 7 7 14-15" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Welcome to Admetos
        </div>
      </div>
    </DistortionWave>
  );
}

export function showArrival(value: string, native: boolean) {
  const source = place(value,innerWidth,innerHeight);
  if (!source || !motionAllowed() || document.querySelector("[data-arrival]") || scrollY > 1) return;
  if (native && !document.body.hasAttribute("data-overview")) return;
  if (!canRenderWave(document.createElement("canvas"))) return;
  const host = document.createElement("div");
  host.dataset.arrival = "";
  host.inert = true;
  host.setAttribute("aria-hidden","true");
  Object.assign(host.style, { position:"fixed", inset:"0", pointerEvents:"none", zIndex:"8000", overflow:"hidden" });
  document.body.append(host);
  const abort = new AbortController();
  const root = createRoot(host, { onUncaughtError: () => finish() });
  const timer = setTimeout(finish, 1800);
  function finish() {
    if (abort.signal.aborted) return;
    abort.abort();
    clearTimeout(timer);
    host.remove();
    queueMicrotask(() => root.unmount());
  }
  for (const name of ["keydown","pointerdown","wheel","resize","pagehide","popstate","scroll"])
    window.addEventListener(name,finish,{capture:true,passive:true,signal:abort.signal});
  document.addEventListener("visibilitychange",finish,{signal:abort.signal});
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",finish,{signal:abort.signal});
  root.render(<Arrival source={source} native={native} finish={finish}/>);
  return finish;
}
