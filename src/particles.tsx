/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */

import React, { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import marks from "../platform/packages/site-kit/product-marks.json";

// Apollo Design · Bencho Particles. A globe cut along the two axes of the
// Admetos mark, folded rings, a wave or the selected product's own geometry.
const W=480, H=400, CX=W/2, CY=H/2, N=4608;
const clamp=(v:number,a:number,b:number)=>Math.min(b,Math.max(a,v));
type Dot={hx:number;hy:number;x:number;y:number;vx:number;vy:number;depth:number};
type Point=[number,number,number];
const angle=(x:number,y:number)=>Math.atan2(y-CY,x-CX);
const stillness=()=>matchMedia("(prefers-reduced-motion:reduce)").matches;
const tau=Math.PI*2;

function sculpture(kind:string):Point[] {
  const cloud:Point[]=[];
  if(kind==="rings") {
    for(let band=0;band<3;band++) for(let i=0;i<N/3;i++) {
      const t=tau*Math.floor(i/12)/128;
      const s=tau*(i%12)/12+.62*Math.sin(3*t);
      const a=band*tau/3-.34, r=153+23*Math.sin(s);
      const x=Math.cos(t)*r, y=Math.sin(t)*r*.46+23*Math.cos(s);
      cloud.push([CX+x*Math.cos(a)-y*Math.sin(a),CY+y*Math.cos(a)+x*Math.sin(a),Math.sin(t)*.63+.34*Math.cos(s)]);
    }
  } else if (kind==="wave") {
    for(let row=0;row<48;row++) for(let col=0;col<96;col++) {
      const u=col/95-.5,v=row/47-.5,t=u*6.5+v*2.6;
      cloud.push([CX+u*416+v*39,CY+Math.sin(t)*82+v*156+29*Math.sin(9*u-4*v),Math.cos(t)*.5+v]);
    }
  } else {
    for(let i=0;i<N;i++) {
      const band=Math.floor(i/96), j=i%96;
      const a=(band+.5)*Math.PI/48, b=(j+(band%2)*.5)*tau/96;
      const r=172*Math.sin(a), z=r*Math.sin(b)/172;
      const x=r*Math.cos(b), y=172*Math.cos(a);
      cloud.push([CX+x+(x<0?-4:4),CY+y+(y<0?-4:4),z]);
    }
    cloud.sort((a,b)=>a[2]-b[2]);
  }
  return cloud;
}

// Adapt Bencho's point sampling to arbitrary product silhouettes.
function homes(kind:string):Point[] {
  if(!Object.hasOwn(marks,kind) && kind!=="chippi")return sculpture(kind);
  const g=document.createElement("canvas").getContext("2d");
  if(!g) return sculpture("admetos");
  const path=new Path2D(kind==="chippi" ? "M12 3A9 9 0 1 0 21 12Q15 12 15 6Q12 6 12 3Z" : marks[kind as keyof typeof marks][2]);
  const pts:Point[]=[];
  const sp=.24;
  for(let y=0,row=0;y<24;y+=sp*.866,row++)for(let x=sp/2+row%2*sp/2;x<24;x+=sp) {
    if(g.isPointInPath(path,x,y,"evenodd")) pts.push([CX+(x-12)*15,CY+(y-12)*15,Math.sin(x/9+y/7)*.6+.37]);
  }
  if(!pts.length)return sculpture("admetos");
  return Array.from({length:N},(_,i)=>pts[Math.floor(i*pts.length/N)]);
}

function Particles({shape,onReady}:{shape:string;onReady:()=>void}) {
  const still = stillness();
  const reach=68, force=31;
  const cv = useRef<HTMLCanvasElement | null>(null);
  const dots = useRef<Dot[]>([]);

  const hand = useRef<{ x: number; y: number } | null>(null);
  const raf = useRef(0);
  const inView = useRef(true);
  const knobs = useRef({ reach, force });


  /* ── give every dot a home in a shape ────────────────── */
  const become = (s:string) => {
    const next = homes(s);
    const ds = dots.current;
    if (!ds.length) {
      dots.current = next.map(([x, y, depth]) => ({ hx: x, hy: y, x, y, depth, vx: 0, vy: 0 }));
      return;
    }
    /* pair by angle round the middle, so the swarm sweeps */
    const a = ds.map((d, i) => [angle(d.x, d.y), i] as const).sort((p, q) => p[0] - q[0]);
    const b = next.map((h, i) => [angle(h[0], h[1]), i] as const).sort((p, q) => p[0] - q[0]);
    a.forEach(([, di], k) => {
      const h = next[b[k][1]];
      ds[di].hx = h[0];
      ds[di].hy = h[1];
      ds[di].depth=h[2];
      if (still) { ds[di].x = h[0]; ds[di].y = h[1]; }
    });
  };

  const draw = () => {
    const c = cv.current;
    if (!c) return;
    const x = c.getContext("2d")!;
    const k = c.width / W;
    x.setTransform(k, 0, 0, k, 0, 0);
    x.clearRect(0, 0, W, H);
    const dark=document.documentElement.dataset.theme==="dark" ||
      (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
    const color=x.createLinearGradient(70,30,360,370);
    const stops=dark ? ["#ffc3ef","#bbb4ff","#7f89ff","#6cefef","#91bdff","#dfa2fa"] : ["#f490b9","#9f7cfa","#4248fe","#00a8be","#3d74ec","#b669eb"];
    stops.forEach((v,i)=>color.addColorStop(i/(stops.length-1),v));
    x.fillStyle=color;
    for (const d of dots.current) {
      const r=1.49+d.depth*.94;
      x.globalAlpha=d.depth<0 ? .32 : .87;
      x.beginPath();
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
      x.fill();
    }
    x.globalAlpha=1;
  };

  const run = () => {
    if (raf.current || stillness() || document.hidden || !inView.current) return;
    let prev = 0;
    const tick = (t: number) => {
      if (document.hidden || !inView.current) { raf.current=0;return; }
      const dt = prev ? clamp((t - prev) / 16.67, 0, 2.5) : 1;
      prev = t;
      const h = hand.current;
      const R = clamp(knobs.current.reach, 30, 160);
      const S = (clamp(knobs.current.force, 0, 100) / 100) * 11;
      let busy = false;
      for (const d of dots.current) {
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
      raf.current = busy ? requestAnimationFrame(tick) : 0;
    };
    raf.current = requestAnimationFrame(tick);
  };

  /* set up once, then follow the Shape knob */
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
  }, []);
  useEffect(() => {
    become(shape);
    draw(); onReady();
    run();
  }, [shape]);
  useEffect(() => () => { cancelAnimationFrame(raf.current); raf.current = 0; }, []);
  useEffect(() => {
    const mo = new MutationObserver(() => draw());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = matchMedia("(prefers-color-scheme:dark)");
    const reduce = matchMedia("(prefers-reduced-motion:reduce)");
    const sync=()=>{
      hand.current=null;
      if(reduce.matches) {
        cancelAnimationFrame(raf.current);raf.current=0;
        dots.current.forEach(d=>{d.x=d.hx;d.y=d.hy;d.vx=0;d.vy=0});
        draw();
      } else run();
    };
    const observer=window.IntersectionObserver ? new IntersectionObserver(entries=>{
      inView.current=entries[0].isIntersecting;sync();
    }) : undefined;
    if(cv.current)observer?.observe(cv.current);
    mq.addEventListener("change",draw);
    reduce.addEventListener("change",sync);
    document.addEventListener("visibilitychange",sync);
    return () => {
      mo.disconnect(); observer?.disconnect(); mq.removeEventListener("change",draw);
      reduce.removeEventListener("change",sync);document.removeEventListener("visibilitychange",sync);
    };
  }, []);

  const where = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = r.width / W;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  };

  const release=()=>{hand.current=null;run()};
  return <canvas ref={cv} aria-hidden="true"
    onPointerMove={e=>{if(stillness() || e.pointerType==="touch")return;hand.current=where(e);run()}}
    onPointerLeave={release} onPointerCancel={release}
    onPointerDown={e=>{
      if(stillness())return;
      const p=where(e);
      for (const d of dots.current) {
        const dx=d.x-p.x,dy=d.y-p.y,dd=Math.hypot(dx,dy);
        if(dd>150||dd<.01)continue;
        const f=(1-dd/150)*13;
        d.vx+=dx/dd*f; d.vy+=dy/dd*f;
      }
      run();
    }}/>;
}

export function mount(field: HTMLElement) {
  if (!document.createElement("canvas").getContext("2d") || !window.Path2D) return;
  const root=createRoot(field.querySelector<HTMLElement>(".field-art")!);
  const controls=field.parentElement?.querySelector<HTMLElement>(".shape-control");
  const choose=(shape:string)=>{
    root.render(<Particles shape={shape} onReady={()=>{ field.dataset.ready="";if (controls) controls.hidden=false; }}/>);
    controls?.querySelectorAll<HTMLButtonElement>("[data-form]").forEach(b=>b.setAttribute("aria-pressed",String(shape===b.dataset.form)));
  };
  controls?.querySelectorAll<HTMLButtonElement>("[data-form]").forEach(b=>b.onclick=()=>choose(b.dataset.form!));
  choose(field.dataset.particles || "admetos");
}
