/*
 * Admetos sign-in pages: the shader light on the art half, which way a step moves, and focus on the step that
 * arrived. Ported from Podium's sign-in (apps/web/src/components/shader.tsx and components/steps.tsx, the owner's
 * own code). Every part is optional: with scripts off the art is the same palette as a still gradient (auth.css),
 * every step cross-fades in from the right, and the browser keeps its own focus.
 *
 * Loaded in the head, not deferred, so the page-reveal listener is in place before the first frame.
 */
(() => {
  "use strict";
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");

  // ---- Step direction (Podium Steps: a step comes in from the side it comes from, Back retraces Forward) ----
  // The old page notes where it was; the new page names the view transition forward, back, or same (a step
  // answered with an error), and base.css moves the step that way. No type means forward.
  const KEY = "admetos.step";
  let backClicked = false;
  addEventListener(
    "click",
    (e) => {
      const a = e.target instanceof Element ? e.target.closest("a.ac-back") : null;
      if (a) backClicked = true;
    },
    true,
  );
  addEventListener("pageswap", (e) => {
    const act = e.activation;
    const traverseBack = !!(act && act.navigationType === "traverse" && act.entry && act.from && act.entry.index < act.from.index);
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ step: document.body?.dataset.step ?? null, back: backClicked || traverseBack }));
    } catch {}
    backClicked = false;
  });
  addEventListener("pagereveal", (e) => {
    let from = null;
    try {
      from = JSON.parse(sessionStorage.getItem(KEY) || "null");
      sessionStorage.removeItem(KEY);
    } catch {}
    if (!e.viewTransition) {
      // A first arrival, not a step: the art's card rises in once (Podium t-enter).
      document.documentElement.classList.add("ac-arrive");
      return;
    }
    const now = document.body?.dataset.step;
    let dir = "forward";
    if (from?.back) dir = "back";
    else if (from?.step != null && now != null) dir = Number(now) < Number(from.step) ? "back" : Number(now) === Number(from.step) ? "same" : "forward";
    try {
      e.viewTransition.types.add(dir);
    } catch {}
  });

  addEventListener("DOMContentLoaded", () => {
    // Text fields take the squircle engine's corner (STANDARD 6); the attribute only names them for it.
    for (const el of document.querySelectorAll('main input:not([type="hidden"], [type="checkbox"], [type="radio"]), main select')) el.setAttribute("data-squircle", "");
    focusStep();
    shader(document.querySelector("canvas.ac-shader"));
  });

  // ---- Focus follows the step: the refused field, else the first field (Podium Steps) ----
  function focusStep() {
    if (document.activeElement && document.activeElement !== document.body) return;
    const field =
      document.querySelector('main [aria-invalid="true"]') ||
      [...document.querySelectorAll('main input:not([type="hidden"], [type="checkbox"], [type="radio"]), main textarea, main select')].find((el) => !el.closest("details:not([open])") && !el.value);
    field?.focus({ preventScroll: true });
  }

  // ---- Shader light (Podium components/shader.tsx, palette "dusk", unchanged) ----
  // Plain WebGL1. DPR capped at 1.5, low-power GPU, paused offscreen and in hidden tabs, one still frame under
  // reduced motion. No WebGL: the canvas stays transparent over the CSS gradient in the same palette.
  const DUSK = ["#b9a7ff", "#ffb8a1", "#7fa4ff", "#fbe9ff"];
  const VERT = "attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }";
  const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uC0, uC1, uC2, uC3;
uniform float uSeed;

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = uv; p.x *= uRes.x / uRes.y;
  float t = uTime * 0.06 + uSeed;

  vec2 q = vec2(fbm(p * 1.2 + vec2(t, -t * 0.7)), fbm(p * 1.2 + vec2(5.2 - t * 0.6, 1.3 + t)));
  vec2 w = p + (q - 0.5) * 0.9;

  vec2 b1 = vec2(0.35 + 0.25 * sin(t * 1.3), 0.30 + 0.20 * cos(t * 1.1));
  vec2 b2 = vec2(0.75 + 0.22 * cos(t * 0.9 + 1.0), 0.65 + 0.18 * sin(t * 1.2));
  vec2 b3 = vec2(0.55 + 0.30 * sin(t * 0.7 + 2.0), 0.15 + 0.15 * cos(t * 0.8 + 0.5));
  float ar = uRes.x / uRes.y;
  b1.x *= ar; b2.x *= ar; b3.x *= ar;

  float k1 = exp(-pow(length(w - b1), 2.0) * 5.0);
  float k2 = exp(-pow(length(w - b2), 2.0) * 4.0);
  float k3 = exp(-pow(length(w - b3), 2.0) * 7.0);

  vec3 col = uC0;
  col = mix(col, uC1, k1 * 0.95);
  col = mix(col, uC2, k2 * 0.9);
  col = mix(col, uC3, k3 * 0.75);

  vec2 fc = gl_FragCoord.xy;
  float weave = (sin(fc.x * 1.9) * sin(fc.y * 1.9)) * 0.02;
  float grain = (hash(fc + fract(uTime) * 61.0) - 0.5) * 0.11;
  col += weave + grain;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

  function shader(canvas) {
    if (!(canvas instanceof HTMLCanvasElement)) return;
    // Hidden on a phone (the art half is not drawn there): no context at all.
    if (getComputedStyle(canvas.parentElement || canvas).display === "none") return;
    const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, powerPreference: "low-power" });
    if (!gl) return;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("shader");
      return s;
    };
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    } catch {
      return;
    }
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n) => gl.getUniformLocation(prog, n);
    const rgb = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
    ["uC0", "uC1", "uC2", "uC3"].forEach((n, i) => gl.uniform3fv(u(n), rgb(DUSK[i])));
    gl.uniform1f(u("uSeed"), 0);
    const uRes = u("uRes");
    const uTime = u("uTime");

    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.uniform2f(uRes, w, h);
    };
    // Wall-clock time, so the light carries on from one step to the next instead of starting over.
    const draw = (seconds) => {
      gl.uniform1f(uTime, seconds);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const clock = () => (Date.now() % 1e7) / 1000;
    const still = () => reduce.matches;

    let raf = 0;
    let visible = true;
    const loop = () => {
      raf = 0;
      if (!visible || document.hidden || still()) return;
      draw(clock());
      raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      if (still()) return draw(4);
      if (!raf) raf = requestAnimationFrame(loop);
    };
    new ResizeObserver(() => {
      resize();
      draw(still() ? 4 : clock());
    }).observe(canvas);
    new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      if (visible) kick();
    }).observe(canvas);
    document.addEventListener("visibilitychange", () => !document.hidden && kick());
    reduce.addEventListener("change", kick);
    resize();
    draw(still() ? 4 : clock());
    canvas.dataset.live = "";
    kick();
  }
})();
