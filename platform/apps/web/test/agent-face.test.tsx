// Every agent is drawn through Orb (components/agent.tsx), which is the agent face: the colour the person
// chose (an ORB_PALETTE index) or the one the agent's id hashes to, and never a canvas in server HTML.
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Orb } from "../src/components/agent";
import { agentSwatch, LIVE_MIN_SIZE, MAX_LIVE } from "./fixtures/previous-ui/components/orb/agent-face";
import { ORB_PALETTE } from "../src/components/orb/palette";

describe("agent face", () => {
  it("wears the chosen colour, else the seed's, and is the same for the same id", () => {
    const chosen = renderToString(<Orb agent={{ id: "agt_01atlas", orb: 2 }} size={32} />);
    expect(chosen).toContain(ORB_PALETTE[2]!.a);
    const seeded = renderToString(<Orb agent={{ id: "agt_01atlas" }} size={32} />);
    expect(seeded).toContain(agentSwatch("agt_01atlas").a);
    expect(renderToString(<Orb agent={{ id: "agt_01atlas" }} size={32} />)).toBe(seeded);
  });

  it("is painted on the server at any size, named only when it stands alone", () => {
    const big = renderToString(<Orb agent={{ id: "agt_01atlas", state: "working" }} size={96} label="Atlas" />);
    expect(big).not.toContain("<canvas");
    expect(big).toContain('role="img"');
    expect(big).toContain('aria-label="Atlas"');
    expect(renderToString(<Orb agent={{ id: "agt_01atlas" }} size={24} />)).toContain('aria-hidden="true"');
    expect([LIVE_MIN_SIZE, MAX_LIVE]).toEqual([64, 4]);
  });
});
