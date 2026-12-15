// Development half of lib/tuning: DialKit's own hook, and the panel. Never imported outside lib/tuning; a
// production build swaps this file for ./stand-in (vite.config.ts).
import { DialRoot } from "dialkit";
import "dialkit/styles.css";

export { useDialKit } from "dialkit";

/** The tuning panel: closed to its icon until opened, bottom right, following the app's theme. */
export function TuningRoot() {
  return <DialRoot position="bottom-right" defaultOpen={false} theme="system" />;
}
