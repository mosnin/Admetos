import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { canRenderWave, direction, place } from "../src/lib/feedback/geometry";
import { pulse } from "../src/lib/feedback/events";
import * as voices from "../src/lib/feedback/sounds.js";

describe("optional interface feedback", () => {
  it("adapts the source rectangle and chooses direction from the action", () => {
    const source = place("250,700,500,50", 400, 800)!;
    expect(source).toEqual({x:100,y:560,w:200,h:40});
    expect(direction(source,400,800)).toBe("vertical");
    expect(direction(place("10,250,90,200",960,600)!,960,600)).toBe("horizontal");
    expect(direction(place("400,350,200,100",960,600)!,960,600)).toBe("center");
    for (const bad of ["", "1,1,0,9", "-1,2,3,4", "980,2,300,2", "1,2,3,4,5"]) expect(place(bad, 390,800)).toBeNull();
  });
  it("keeps the dashboard usable without fast WebGL and releases a successful probe", () => {
    const getContext = vi.fn();
    const canvas = { getContext } as unknown as HTMLCanvasElement;
    getContext.mockReturnValueOnce(null).mockImplementationOnce(() => { throw new Error("unavailable"); });
    expect(canRenderWave(canvas)).toBe(false);
    expect(getContext).toHaveBeenCalledWith("webgl2", { failIfMajorPerformanceCaveat: true });
    expect(canRenderWave(canvas)).toBe(false);
    const loseContext = vi.fn();
    getContext.mockReturnValueOnce({ getExtension: () => ({ loseContext }) });
    expect(canRenderWave(canvas)).toBe(true);
    expect(loseContext).toHaveBeenCalledOnce();
  });
  it("sends exactly the two requested patterns and tolerates unavailable hardware", () => {
    const trigger = vi.fn();
    const touch = { trigger, cancel:vi.fn() };
    pulse(touch,"light");
    pulse(touch,"medium");
    expect(trigger.mock.calls).toEqual([[[{duration:15}],{intensity:.4}],[[{duration:25}],{intensity:.7}]]);
    trigger.mockImplementation(() => {throw new Error("unsupported");});
    expect(() => pulse(touch,"medium")).not.toThrow();
  });
  it("can import every sound without an audio device or DOM", () => {
    expect(Object.keys(voices).filter(name=>name!=="silence")).toHaveLength(8);
    for (const play of Object.values(voices)) expect(() => play()).not.toThrow();
  });
  it("keeps the original eight masks and both vendor declarations", () => {
    const css = readFileSync(new URL("../src/styles/progressive-blur.css",import.meta.url),"utf8");
    for (let i=1;i<=8;i++) {
      const block = css.split(".progressive-blur .blur-"+i+" {")[1]!.split("}")[0]!;
      const start = 100 - i * 12.5;
      const mask = ["transparent "+start+"%", "#000 "+(start+12.5)+"%"+(i===1?"":" "+(start+25)+"%")];
      if(i>2) mask.push("transparent "+(start+37.5)+"%");
      expect(block).toContain("z-index: "+i+";");
      for(const prefix of ["-webkit-",""]) {
        expect(block).toContain("\n  "+prefix+"backdrop-filter: blur("+(10/2**(8-i))+"px);");
        expect(block).toContain("\n  "+prefix+"mask-image: linear-gradient(var(--blur-direction), "+mask.join(", ")+");");
      }
    }
  });
});
