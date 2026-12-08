

/**
 * <AgentOrb>: the animated agent sprite used across every Admetos product.
 * React 19, web. Requires agent-orb.css to be loaded globally.
 *
 *   <AgentOrb seed={orbSeed(agent)} size={32} state="working" />
 *
 *   // Standing alone (no visible name next to it): give it a label.
 *   <AgentOrb seed={seed} size={96} label={agent.name} />
 *
 * The orb blinks once on hover or keyboard focus of itself or of any
 * interactive ancestor (a row link, a button). That is pure CSS; nothing to
 * wire. Offscreen orbs pause through one shared IntersectionObserver.
 */

import type { CSSProperties } from "react";
import { observeOrb } from "./observe";
import {
  orbHasEyes,
  orbIdentity,
  type OrbSize,
  type OrbState,
} from "./palette";

export type AgentOrbProps = {
  /** `agents.admetosAgentId` when present, else the product's local agent id. Use `orbSeed(agent)`. */
  seed: string;
  /** One of 16, 20, 24, 32, 40, 64, 96. Eyes are dropped at 16 and 20. */
  size?: OrbSize;
  /** working: faster swirl and a gentle pulse. idle: slow breathe. paused/offline: still, grey, eyes half closed. */
  state?: OrbState;
  /**
   * The agent's name, only when the orb stands alone. With a label the orb is
   * `role="img"`; without one it is `aria-hidden` (the visible name next to it
   * already says who it is).
   */
  label?: string;
  /** An occasional blink every 6 to 12 s while idle or working. Off by default. */
  idleBlink?: boolean;
  className?: string;
  style?: CSSProperties;
};

type OrbVars = CSSProperties & Record<`--ao-${string}`, string>;

export function AgentOrb({
  seed,
  size = 32,
  state = "idle",
  label,
  idleBlink = false,
  className,
  style,
}: AgentOrbProps) {
  const id = orbIdentity(seed);
  const vars: OrbVars = {
    "--ao-size": `${size}px`,
    "--ao-a": id.swatch.a,
    "--ao-b": id.swatch.b,
    "--ao-c": id.swatch.c,
    "--ao-angle": `${id.angle}deg`,
    "--ao-phase": String(id.phase),
    "--ao-blink-every": `${id.blinkEvery}s`,
    ...style,
  };
  const eyes = orbHasEyes(size);

  return (
    <span
      // React 19: a ref callback may return its cleanup.
      ref={(el) => (el ? observeOrb(el) : undefined)}
      className={className ? `ao ${className}` : "ao"}
      data-state={state}
      data-size={size}
      data-idle-blink={idleBlink && eyes ? "" : undefined}
      style={vars}
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
    >
      <span className="ao-body">
        <span className="ao-swirl ao-swirl-1" />
        <span className="ao-swirl ao-swirl-2" />
        <span className="ao-flow" />
        <span className="ao-light" />
      </span>
      {eyes ? (
        <span className="ao-eyes">
          <span className="ao-lids">
            <span className="ao-eye" />
            <span className="ao-eye" />
          </span>
        </span>
      ) : null}
    </span>
  );
}

export { orbSeed, orbIdentity, ORB_PALETTE, ORB_SIZES } from "./palette";
export type { OrbSize, OrbState } from "./palette";
