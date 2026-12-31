// Legacy fixture constants only. No runtime consumer.
import type { DialConfig } from "dialkit/store";

export const PRELOADER = {
  // 1. The mark alone.
  logo: [1100, 600, 1800, 10],
  // How the mark arrives inside step 1: from a blur and 0.88 scale.
  settle: [760, 300, 1200, 10],
  // The band of light crossing the mark inside step 1.
  sweep: [1100, 500, 1800, 10],
  // 2. Mark rises, the workspace's name fades in.
  lockup: [700, 300, 1200, 10],
  // 3. Both fade into the dashboard.
  out: [400, 200, 800, 10],
  replay: { type: "action", label: "Replay" },
} satisfies DialConfig;
