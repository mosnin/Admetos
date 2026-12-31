import { useEffect } from "react";
import { useWebHaptics } from "web-haptics/react";
import { installFeedback } from "./events";
import { motionAllowed, positionOf } from "./geometry";

export function Feedback() {
  const { trigger, cancel } = useWebHaptics({ debug:false });
  useEffect(() => installFeedback({ trigger, cancel }), [trigger, cancel]);
  return null;
}

// The React router can hand off the geometry in memory, with no browser storage.
let handoff: {rect:string; at:number} | undefined;
export function leaveSetup(button: HTMLElement) {
  if (!motionAllowed()) return;
  handoff = { rect:positionOf(button), at:performance.now() };
  void import("./wave").catch(()=>{});
}
export function useArrival(path: string, ready: boolean) {
  useEffect(() => {
    if (path !== "/") { handoff = undefined; return; }
    if (!ready || !handoff) return;
    const request = handoff;
    let gone = false;
    let stop: (()=>void) | undefined;
    void import("./wave").then(({showArrival}) => {
      if (gone || request !== handoff) return;
      handoff = undefined;
      if (performance.now()-request.at < 1800) stop = showArrival(request.rect,false);
    }).catch(()=>{ handoff = undefined; });
    return () => { gone=true; stop?.(); };
  }, [path,ready]);
}
