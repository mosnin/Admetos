/*!
Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/
// Bencho one-time-code and particles from Apollo Design. Native controls
// preserve browser autofill, text selection and the Accounts form action.
(() => {
  for (const field of document.querySelectorAll(".code-entry input[autocomplete=one-time-code]")) {
    const group = document.createElement("span");
    group.className = "otp";
    const face = document.createElement("span");
    face.className = "otp-face";
    face.setAttribute("aria-hidden", "true");
    const slots = Array.from({ length: field.maxLength }, () => document.createElement("span"));
    face.append(...slots);
    field.before(group);
    group.append(field, face);
    function refresh() {
      const from = field.selectionStart ?? field.value.length;
      const to = field.selectionEnd ?? from;
      for (const [i, cell] of slots.entries()) {
        const digit = field.value[i] || "";
        if (cell.textContent !== digit) cell.textContent = digit;
        cell.toggleAttribute("data-focus", from === to ? i === Math.min(slots.length - 1, from) : i >= from && i < to);
      }
    }
    field.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.shiftKey) return;
      const index = slots.findIndex(cell => cell.getBoundingClientRect().right >= event.clientX);
      const pos = index < 0 ? field.value.length : Math.min(index, field.value.length);
      event.preventDefault();
      field.focus();
      field.setSelectionRange(pos, Math.min(pos + 1, field.value.length));
      refresh();
    });
    for (const name of ["input", "change", "keyup", "select", "focus", "selectionchange"]) {
      field.addEventListener(name, refresh);
    }
    window.addEventListener("pageshow", refresh);
    refresh();
  }

  const c = document.querySelector("canvas[data-orbit-bencho=particles]");
  if (!c || !c.getContext("2d")) return;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const desktop = matchMedia("(min-width: 841px)");
  const W = 480, H = 400;
  const scale = Math.min(2, devicePixelRatio || 1);
  c.width = W * scale;
  c.height = H * scale;
  let hand = null, raf = 0, dots = [];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  // Sample the Admetos mark on the Bencho hexagonal lattice.
  function compose() {
    if (!desktop.matches) return;
    dots = [];
    const gap = 7.8, stride = gap * Math.sqrt(3) / 2;
    for (let j = -24; j <= 24; j++) {
      for (let i = -22; i <= 22; i++) {
        const x = (i + Math.abs(j % 2) / 2) * gap, y = j * stride;
        const radius = Math.hypot(x, y);
        if (radius > 158 || (radius > 124 && radius < 139)) continue;
        if (radius < 140 && (Math.abs(x) < 6 || Math.abs(y) < 6)) continue;
        dots.push({ x:x+W/2, y:y+H/2, hx:x+W/2, hy:y+H/2, vx:0, vy:0 });
      }
    }
    draw();
    c.dataset.ready = "";
  }
  const draw = () => {
    const x = c.getContext("2d");
    const k = c.width / W;
    x.setTransform(k, 0, 0, k, 0, 0);
    x.clearRect(0, 0, W, H);
    const ink = x.createLinearGradient(90, 70, 325, 344);
    ink.addColorStop(0, "#8a43fc");
    ink.addColorStop(.34, "#2754ed");
    ink.addColorStop(.7, "#00bbd9");
    ink.addColorStop(1, "#943ae9");
    x.fillStyle = ink;
    const r = 2.35;
    x.beginPath();
    for (const d of dots) {
      const sp = Math.hypot(d.vx, d.vy);
      if (sp < 0.3) {
        x.moveTo(d.x + r, d.y);
        x.arc(d.x, d.y, r, 0, Math.PI * 2);
      } else {
        /* long along its path, a little thin across it */
        const s = Math.min(2.6, 1 + sp * 0.12);
        const rot = Math.atan2(d.vy, d.vx);
        x.moveTo(d.x + Math.cos(rot) * r * s, d.y + Math.sin(rot) * r * s);
        x.ellipse(d.x, d.y, r * s, r / Math.sqrt(s), rot, 0, Math.PI * 2);
      }
    }
    x.fill();
  };

  const run = () => {
    if (raf) return;
    let prev = 0;
    const tick = (t) => {
      const dt = prev ? clamp((t - prev) / 16.67, 0, 2.5) : 1;
      prev = t;
      const h = hand;
      const R = 80;
      const S = 5.3;
      let busy = false;
      for (const d of dots) {
        if (h) {
          const dx = d.x - h.x;
          const dy = d.y - h.y;
          const dd = Math.hypot(dx, dy);
          if (dd < R && dd > 0.01) {
            const f = Math.pow(1 - dd / R, 2) * S;
            d.vx += (dx / dd) * f * dt;
            d.vy += (dy / dd) * f * dt;
          }
        }
        d.vx = (d.vx + (d.hx - d.x) * 0.05 * dt) * Math.pow(0.84, dt);
        d.vy = (d.vy + (d.hy - d.y) * 0.05 * dt) * Math.pow(0.84, dt);
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        if (Math.abs(d.hx - d.x) < 0.05 && Math.abs(d.hy - d.y) < 0.05 && Math.abs(d.vx) < 0.02 && Math.abs(d.vy) < 0.02) {
          d.x = d.hx; d.y = d.hy; d.vx = 0; d.vy = 0;
        } else busy = true;
      }
      draw();
      raf = busy ? requestAnimationFrame(tick) : 0;
    };
    raf = requestAnimationFrame(tick);
  };

  /* set up once, then follow the Shape knob */
  c.addEventListener("pointermove", e => {
    if (motion.matches || !desktop.matches) return;
    const r = c.getBoundingClientRect();
    if (r.width === 0) return;
    hand = {x:(e.clientX - r.left)*W/r.width, y:(e.clientY - r.top)*H/r.height};
    run();
  });
  const leave = () => { hand = null; if (raf) return; run(); };
  c.addEventListener("pointerleave", leave);
  c.addEventListener("pointercancel", leave);
  const reset = () => { cancelAnimationFrame(raf); raf = 0; hand = null; compose(); };
  desktop.addEventListener("change", reset);
  motion.addEventListener("change", reset);
  compose();
})();
