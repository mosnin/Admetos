// Legacy fixture constants only. No runtime consumer.
import type { DialConfig } from "dialkit/store";

export const STEPS = {
  // The arriving step: a spring, critically damped at bounce 0. Seconds.
  enter: { bounce: [0, 0, 0.3, 0.01], duration: [0.42, 0.2, 0.8, 0.01] },
  // How far a step travels, in px: in from the side it comes from, out the way it came.
  slide: { in: [28, 0, 64, 1], out: [20, 0, 64, 1] },
  // Blur at the far end of the travel, in px.
  blur: { in: [4, 0, 12, 0.5], out: [3, 0, 12, 0.5] },
} satisfies DialConfig;
