// Background badge reads can outlive their listing during rapid navigation.
// A restored page can have different permissions from the saved document.
export function visibleRead(read: (signal: AbortSignal) => Promise<void>, delay = 0) {
  let task: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let leaving = false;
  function stop() {
    clearTimeout(timer);
    task?.abort();
    task = undefined;
  }
  function update() {
    if (document.hidden || leaving) {
      stop();
      return;
    }
    if (task) return;
    const next = new AbortController();
    task = next;
    const start = () => {
      if (!next.signal.aborted && !document.hidden && !leaving) void read(next.signal).catch(() => {});
    };
    if (delay) timer = setTimeout(start, delay);
    else start();
  }
  function hide() {
    leaving = true;
    stop();
  }
  function show() {
    leaving = false;
    update();
  }
  document.addEventListener("visibilitychange", update);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  update();
  return () => {
    stop();
    document.removeEventListener("visibilitychange", update);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
  };
}
