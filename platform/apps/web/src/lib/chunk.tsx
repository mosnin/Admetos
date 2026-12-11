// A component that lives in its own chunk. The first render without it suspends while the chunk loads;
// once it is here (loaded by an earlier render or by preload) it renders straight away, so a chunk fetched
// while the browser was idle never shows a loading state.
import { type ComponentType, lazy } from "react";

export type Chunked<P> = ComponentType<P> & { preload: () => Promise<unknown> };

export function chunk<M, K extends keyof M, P extends object = Record<string, never>>(load: () => Promise<M>, name: K): Chunked<P> {
  let ready: ComponentType<P> | null = null;
  const get = () => load().then((m) => (ready = m[name] as ComponentType<P>));
  const Lazy = lazy(() => get().then((c) => ({ default: c })));
  function Chunk(props: P) {
    const C = ready;
    return C ? <C {...props} /> : <Lazy {...props} />;
  }
  return Object.assign(Chunk, { preload: get });
}
