"use client";

/**
 * <AgentFace>: an AI agent's face, everywhere an agent is drawn.
 *
 *   <AgentFace seed={orbSeed(agent)} color={agent.orbColor} size={32} />
 *   <AgentFace seed={seed} size={96} state="thinking" label={agent.name} />
 *
 * Colour is identity, never status: it is the agent's chosen palette entry
 * (`color`, a name from ORB_PALETTE) or, when none was chosen, the entry its
 * seed hashes to, so it is stable and the same in every Admetos product.
 * State is carried by the face's expression only.
 *
 * Browsers cap live WebGL contexts per page (about 16), so the shader body is
 * drawn only for faces at least LIVE_MIN_SIZE wide and for at most MAX_LIVE
 * faces at once. Every other face is the painted body with the same eyes, no
 * canvas, no gaze and no idle blink, which is what a list of agents wants.
 */

import {
  type CSSProperties,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from "react";
import type { AIAmplitude, AIState } from "./ai-core";
import AIOrbFace from "./ai-orb-face";
import { ORB_PALETTE, type OrbSwatch, orbIdentity } from "./palette";

/** Faces this wide or wider may draw the live shader body. */
export const LIVE_MIN_SIZE = 64;
/** Live shader faces allowed on one page at once. */
export const MAX_LIVE = 4;

/** The face's states, plus the presence words agents already use. */
export type AgentFaceState = AIState | "working" | "paused" | "offline";

export type AgentFaceProps = {
  /** `agents.admetosAgentId` when present, else the local agent id. Use `orbSeed(agent)`. */
  seed: string;
  /** The agent's chosen colour: a name from ORB_PALETTE. Unknown or empty falls back to the seed's. */
  color?: string | null;
  /** A product's own swatch (for one that stores a free colour); wins over `color` and the seed. */
  swatch?: Pick<OrbSwatch, "a" | "c">;
  /** Pixels. */
  size?: number;
  state?: AgentFaceState;
  /** The agent's name, only when the face stands alone; otherwise it is hidden from assistive tech. */
  label?: string;
  /** Live voice level, 0 to 1 (a number or a MotionValue): widens the eyes and stirs the body. */
  amplitude?: AIAmplitude;
  /** `auto` (default) draws the shader body when the face is large and a slot is free. */
  live?: boolean | "auto";
  className?: string;
  style?: CSSProperties;
};

/** Ink for the eyes: dark on every palette entry, in both themes. */
const FEATURE = "oklch(24% 0.03 280)";

/** The swatch an agent wears: its chosen one when valid, else its seed's. */
export function agentSwatch(seed: string, color?: string | null): OrbSwatch {
  const chosen = color ? ORB_PALETTE.find((s) => s.name === color) : undefined;
  return chosen ?? orbIdentity(seed).swatch;
}

/** True when `color` names a palette entry. Use it to validate a stored choice. */
export function isAgentColor(color: unknown): color is string {
  return typeof color === "string" && ORB_PALETTE.some((s) => s.name === color);
}

/** Faces wanting a shader body, in the order they asked; the first MAX_LIVE get one. */
const liveQueue: symbol[] = [];
const liveListeners = new Set<() => void>();
const notifyLive = () => {
  for (const listener of liveListeners) listener();
};
const subscribeLive = (listener: () => void) => {
  liveListeners.add(listener);
  return () => {
    liveListeners.delete(listener);
  };
};

/**
 * Hold one of MAX_LIVE shader slots while `want` holds. A face that has to
 * wait is painted, and takes a slot as soon as one frees. The server render
 * never holds one, so no canvas is ever in server HTML.
 */
function useLiveSlot(want: boolean): boolean {
  const [token] = useState(() => Symbol("face"));
  useEffect(() => {
    if (!want) return;
    liveQueue.push(token);
    notifyLive();
    return () => {
      liveQueue.splice(liveQueue.indexOf(token), 1);
      notifyLive();
    };
  }, [want, token]);
  return useSyncExternalStore(
    subscribeLive,
    () => {
      const at = liveQueue.indexOf(token);
      return at > -1 && at < MAX_LIVE;
    },
    () => false,
  );
}

function faceState(state: AgentFaceState): AIState {
  if (state === "working") return "streaming";
  if (state === "paused" || state === "offline") return "idle";
  return state;
}

export function AgentFace({
  seed,
  color,
  swatch: own,
  size = 32,
  state = "idle",
  label,
  amplitude,
  live = "auto",
  className,
  style,
}: AgentFaceProps) {
  const swatch = own ?? agentSwatch(seed, color);
  const resting = state === "paused" || state === "offline";
  const wantsLive = live === true || (live === "auto" && size >= LIVE_MIN_SIZE);
  const isLive = useLiveSlot(wantsLive && !resting);

  return (
    <span
      className={className}
      data-agent-face=""
      data-state={state}
      style={{
        display: "inline-flex",
        flexShrink: 0,
        height: size,
        width: size,
        ...(resting ? { filter: "grayscale(0.85) opacity(0.75)" } : null),
        ...style,
      }}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <AIOrbFace
        amplitude={amplitude}
        blink={isLive}
        colors={{ body: swatch.a, bodyEdge: swatch.c, feature: FEATURE }}
        expression={resting ? "content" : undefined}
        gaze={isLive}
        live={isLive}
        size={size}
        state={faceState(state)}
      />
    </span>
  );
}

/**
 * The colour picker shown where an agent is edited: one small face per palette
 * entry, as native radio buttons (arrow keys move between them). `value` empty
 * means "the seed's colour", which shows as selected.
 */
export function AgentColorPicker({
  seed,
  value,
  onChange,
  size = 28,
  className,
  label = "Colour",
}: {
  seed: string;
  value?: string | null;
  onChange: (color: string) => void;
  size?: number;
  className?: string;
  label?: string;
}) {
  const group = useId();
  const [focused, setFocused] = useState<string | null>(null);
  const current = agentSwatch(seed, value).name;
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={className}
      style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
    >
      {ORB_PALETTE.map((swatch) => {
        const on = swatch.name === current;
        const name = swatch.name.charAt(0).toUpperCase() + swatch.name.slice(1);
        return (
          <label
            key={swatch.name}
            title={name}
            style={{
              borderRadius: 9999,
              boxShadow:
                on || focused === swatch.name ? "0 0 0 2px currentColor" : "none",
              cursor: "pointer",
              display: "inline-flex",
              opacity: on || focused === swatch.name ? 1 : 0.9,
              padding: 2,
              position: "relative",
            }}
          >
            <input
              type="radio"
              name={group}
              value={swatch.name}
              checked={on}
              aria-label={name}
              onChange={() => onChange(swatch.name)}
              onFocus={() => setFocused(swatch.name)}
              onBlur={() => setFocused(null)}
              style={{
                cursor: "pointer",
                inset: 0,
                margin: 0,
                opacity: 0,
                position: "absolute",
              }}
            />
            <AgentFace seed={seed} color={swatch.name} size={size} live={false} />
          </label>
        );
      })}
    </div>
  );
}
