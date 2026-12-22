// Cue Sounds · sounds.cuedesign.space. Only the eight voices used by Admetos.
// A shared graph, no samples to download, and no work at import time.
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const rand = seed => () => (seed = seed * 16807 % 2147483647) / 2147483647;
const tau = Math.PI * 2;
function gain(x, value) {
  const g = x.createGain();
  g.gain.value = value;
  return g;
}
function filter(x, type, hz, q = 1) {
  const f = x.createBiquadFilter();
  f.type = type; f.frequency.value = hz; f.Q.value = q;
  return f;
}
function shape(x, size, curve) {
  const node = x.createWaveShaper();
  node.curve = Float32Array.from({ length: size }, (_, i) => curve(i * 2 / (size - 1) - 1));
  node.oversample = "2x";
  return node;
}
function room(x, seconds, fill) {
  const convolver = x.createConvolver(), sr = x.sampleRate;
  const impulse = x.createBuffer(2, Math.floor(sr * seconds), sr);
  for (let ch = 0; ch < 2; ++ch) fill(impulse.getChannelData(ch), sr, ch);
  convolver.buffer = impulse;
  return convolver;
}
function chain(x) {
  const dry = x.createGain(), mix = x.createGain();
  const warm = filter(x, "lowshelf", 220), tame = filter(x, "highshelf", 5500);
  warm.gain.value = 3; tame.gain.value = -6;
  const sat = shape(x, 1024, v => Math.tanh(v * 1.6) / Math.tanh(1.6));
  dry.connect(warm).connect(tame).connect(filter(x, "lowpass", 11000, .5)).connect(sat).connect(mix);
  for (const [delay, pan, level] of [[.011,.7,.2],[.019,-.7,.16]]) {
    const d = x.createDelay(.05), p = x.createStereoPanner();
    d.delayTime.value = delay; p.pan.value = pan;
    sat.connect(d).connect(filter(x, "lowpass", 3500)).connect(gain(x, level)).connect(p).connect(mix);
  }
  const tail = room(x, 1.1, (data, sr, ch) => {
    const random = rand(3 + ch * 7);
    for (let i = 0; i < data.length; i++)
      data[i] = (random()*2 - 1) * (1-i/data.length)**4 * Math.min(1, i/(sr*.015));
  });
  const wet = gain(x, .2), volume = gain(x, .9), comp = x.createDynamicsCompressor();
  sat.connect(filter(x, "lowpass", 3200)).connect(tail).connect(wet).connect(mix);
  comp.threshold.value = -18; comp.ratio.value = 2.5; comp.attack.value = .004; comp.release.value = .12;
  mix.connect(comp).connect(volume).connect(x.destination);
  return { dry, wet, volume };
}

function envelope(x, out, t, peak, attack, decay, start = .0001) {
  const g = x.createGain();
  g.gain.setValueAtTime(start, t);
  g.gain.linearRampToValueAtTime(peak, t+attack);
  g.gain.exponentialRampToValueAtTime(.0001, t+attack+decay);
  if (!start) g.gain.setValueAtTime(0, t+attack+decay+.002);
  g.connect(out);
  return g;
}
function tone(x, out, t, f, peak, attack, decay, to = 0, glide = decay, detune = 0, drop = 0, tick = false) {
  const osc = x.createOscillator();
  osc.detune.value = detune;
  osc.frequency.setValueAtTime(f*(1+drop), t);
  if (drop) osc.frequency.exponentialRampToValueAtTime(f, t+.012);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t+glide);
  osc.connect(envelope(x,out,t,peak,attack,decay,tick ? 0 : .0001));
  osc.start(t); osc.stop(t + attack + decay + (tick ? .01 : .05));
  return osc;
}
let noiseBuffer;
function noiseSource(x) {
  if (!noiseBuffer || noiseBuffer.sampleRate !== x.sampleRate) {
    noiseBuffer = x.createBuffer(1,x.sampleRate,x.sampleRate);
    const d = noiseBuffer.getChannelData(0), random = rand(11);
    let last = 0;
    for (let i=0; i<d.length; ++i) {
      const w = random()*2-1;
      last = (last+.04*w)/1.04;
      d[i] = w*.6 + last*3;
    }
  }
  const n = x.createBufferSource(); n.buffer = noiseBuffer;
  return n;
}
function noise(x, out, t, freq, q, peak, attack, decay, to) {
  const n = noiseSource(x), f = filter(x, "bandpass", freq, q);
  f.frequency.setValueAtTime(freq,t);
  if (to) f.frequency.exponentialRampToValueAtTime(to,t+attack+decay);
  n.connect(f).connect(envelope(x,out,t,peak,attack,decay));
  n.start(t); n.stop(t+attack+decay+.05);
}
function hit(x,o,t,f,q,peak,decay) {
  noise(x,o,t,f,q,peak*.8,.0005,decay);
}

/*!
 * Foley materials and renderer adapted from jiggicons (src/engine/library-sfx.mjs).
 * MIT License, Copyright (c) 2026 Adrian Abelarde.
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 * persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice
 * and this permission notice shall be included in all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const modes = (u,list) => list.reduce((sum,[hz,g,d]) => sum+g*Math.exp(-u/d)*Math.sin(tau*hz*u),0);
const materials = {
  cloth: [.002,.24,.1,1,(u,n,p) => Math.exp(-u/.032)*Math.sin(tau*170*p*u)+modes(u*p,[[380,.12,.015]])+.12*n*Math.exp(-u/.004)],
  glass: [.0012,.55,.4,.55,(u,n,p) => modes(u*p,[[1180,.5,.09],[1188,.2,.075],[2620,.12,.04]])+.14*n*Math.exp(-u/.0015)],
  tick: [.0006,.7,.06,.7,(u,n,p) => modes(u*p,[[640,.25,.01],[880,.45,.012],[1320,.2,.006]])+.34*n*Math.exp(-u/.0015)],
  rubber: [.002,.32,.2,1,(u,n,p) => Math.exp(-u/.04)*Math.sin(tau*p*(190*u+15*.02*(1-Math.exp(-u/.02))))+modes(u*p,[[520,.15,.02]])+.25*n*Math.exp(-u/.01)],
};
function foley(x,o,t,material,v,p,r,seed) {
  const [attack,texture,tail,level,voice] = materials[material];
  const rate = x.sampleRate, buffer = x.createBuffer(1,Math.ceil((tail+.06)*rate),rate);
  const d = buffer.getChannelData(0), b = Math.ceil(tail*rate), pitch = clamp(p**.55,.8,1.26)*r;
  let st = (seed+4821)>>>0, c=0;
  const random = () => {
    st = (st+0x6D2B79F5)>>>0;
    let z = st;
    z = Math.imul(z^(z>>>15),z|1);
    z ^= z+Math.imul(z^(z>>>7),z|61);
    return (((z^(z>>>14))>>>0)/4294967296)*2-1;
  };
  for(let i=0;i<b;i++){
    const u=i/rate;
    c+=texture*(random()-c);
    d[i]=v*level*(1-Math.exp(-u/attack))*voice(u,c,pitch)*Math.min(1,(b-i)/(.015*rate));
  }
  const sm=Math.exp(-tau*6000/rate);
  for(let pass=0;pass<2;pass++){
    let q=0;
    for(let i=0;i<d.length;i++) q=d[i]=d[i]*(1-sm)+q*sm;
  }
  const dry=d.slice(),dk=Math.exp(-tau*2500/rate);
  for(const [ms,g] of [[9,.16],[15,.11],[23,.07],[31,.04]]){
    const off=Math.round(ms/1000*rate);
    let q=0;
    for(let i=off;i<d.length;i++){q=dry[i-off]*(1-dk)+q*dk;d[i]+=g*q;}
  }
  d[d.length-1]=0;
  const s=x.createBufferSource();s.buffer=buffer;s.connect(o);s.start(t);
}

// Checkout 01 and 02 use only the soft and crystal paths of Cue's note renderer.
function checkout(x,o,t,r,crystal) {
  const hi=x.createGain(), lim=gain(x,1.4);
  const clip=shape(x,1025,v=>{
    const a=Math.abs(v);
    return Math.sign(v)*(a<.65?a:.65+.3*Math.tanh((a-.65)/.3));
  });
  lim.connect(clip).connect(o);
  hi.connect(filter(x,"highpass",120,.6)).connect(filter(x,"lowpass",crystal?12000:6500,.5)).connect(lim);
  const space=room(x,.16,(d,sr,ch)=>{
    for(let i=0;i<d.length;i++) d[i]=(Math.random()*2-1)*Math.exp(-i/(sr*.03));
    for(const [s,g] of [[.006,.6],[.011,-.45],[.019,.3],[.029,-.2]]) d[Math.floor(s*sr)+ch*41]+=g;
  });
  hi.connect(filter(x,"highpass",450,.7)).connect(space).connect(gain(x,crystal?.12:.06)).connect(lim);
  const white=x.createBuffer(1,x.sampleRate,x.sampleRate), nd=white.getChannelData(0);
  for(let i=0;i<nd.length;i++) nd[i]=Math.random()*2-1;
  function tick(at,f,g){
    const src=x.createBufferSource();src.buffer=white;
    const d=crystal?.0025:.003;
    const fl=crystal?filter(x,"bandpass",clamp(f*1.5,3000,8500),2):filter(x,"lowpass",clamp(f,1200,4000),1.4);
    src.connect(fl).connect(envelope(x,hi,at,g*(crystal?.8:.6),.0004,d,0));
    src.start(at,Math.random()*.9);src.stop(at+d+.01);
    if(crystal) tone(x,hi,at,clamp(f*1.2,2000,6500),g*.4,.0012,.022,0,0,0,0,true);
  }
  function note(at,f,to,d,g){
    const gl=Math.min(d*.85,.12);
    if(crystal){
      const len=clamp(d*.6,.06,.26);
      for(const [m,gg,dd] of [[1,1,1],[1.007,.45,.9],[2.76,.38,.45],[5.4,.16,.25],[8.93,.07,.14]])
        tone(x,hi,at,f*m,g*gg*.5,.0008,Math.max(.012,len*dd),to*m,gl,0,.006,true);
    } else {
      const len=clamp(d*.45,.035,.18);
      tone(x,hi,at,f,g*.7,.0012,len,to,gl,0,.012,true);
      tone(x,hi,at,f*2,g*.14,.0012,len*.35,to*2,gl,0,.012,true);
    }
    tick(at,clamp(f*4,2400,6000),g*.45);
  }
  tick(t,(crystal?2265.688:2721.378)*r,.45*2.2);
  note(t+.02,440*2**(7/12)*r,440*2**(14/12)*r,.12,.45);
  if(crystal) note(t+.14,440*2**(19/12)*r,0,.26,.42);
}

let ctx, bus;
export function silence() {
  if (!ctx) return;
  const closing = ctx;
  ctx = bus = undefined;
  try { closing.close().catch(()=>{}); } catch { /* unavailable */ }
}
function cue(level, play) {
  return ({ pitch=0, volume=.9, space=.2 }={}) => {
    if (typeof window === "undefined" || !(volume>0)) return;
    try {
      if (!ctx || ctx.state==="closed") {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        bus = chain(ctx);
      }
      const x=ctx;
      const start = () => {
        if (x!==ctx || x.state!=="running") return;
        bus.wet.gain.value=clamp(space,0,1);
        bus.volume.gain.value=clamp(volume,0,1);
        const input=gain(x,level);
        input.connect(bus.dry);
        play(x,input,x.currentTime+.005,2**(pitch/12));
      };
      if (x.state==="running") start();
      else {
        const when=performance.now();
        void x.resume().then(()=>{if(performance.now()-when<250) start();}).catch(()=>{});
      }
    } catch { silence(); }
  };
}

export const clothTouch = cue(.374,(x,o,t,r)=>foley(x,o,t,"cloth",.6,1,r,242));
export const ripple = cue(1.465,(x,o,t,r)=>{
  const osc=tone(x,o,t,620*r,.22,.004,.45);
  const lfo=x.createOscillator(),lg=x.createGain();
  lfo.frequency.setValueAtTime(22,t);lfo.frequency.exponentialRampToValueAtTime(6,t+.45);
  lg.gain.setValueAtTime(70,t);lg.gain.exponentialRampToValueAtTime(1,t+.45);
  lfo.connect(lg).connect(osc.frequency);lfo.start(t);lfo.stop(t+.5);
});
export const trashDrop = cue(1.891,(x,o,t,r)=>{
  const n=noiseSource(x),fl=filter(x,"bandpass",600,1.2),g=x.createGain();
  fl.frequency.setValueAtTime(600,t);fl.frequency.exponentialRampToValueAtTime(1600,t+.1);
  g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(.06,t+.04);g.gain.exponentialRampToValueAtTime(.0001,t+.1);
  n.connect(fl).connect(g).connect(o);n.start(t);n.stop(t+.15);
  hit(x,o,t+.1,1200,1.5,.4,.015);
  tone(x,o,t+.1,672,.088,.0015,.045,600,.02);
  for(const [m,a,d] of [[1,1,1],[1.34,.7,.8],[1.87,.45,.6],[2.71,.25,.4]]) tone(x,o,t+.1,520*r*m,.06*a,.0008,.3*d);
});
export const deepThink = cue(1.557,(x,o,t,r)=>{
  foley(x,o,t,"glass",.16,.9,r,2001);
  const lp=filter(x,"lowpass",1100*r,.7);lp.connect(o);
  [293.66,440,587.33].forEach((f,i)=>tone(x,lp,t+.02,f*r,.07,.25,.7,0,0,[0,7,-6][i]));
  noise(x,lp,t,2200*r,.7,.02,.25,.5);
});
export const sunrise = cue(1.796,(x,o,t,r)=>{
  const lp=filter(x,"lowpass",700*r);lp.connect(o);
  lp.frequency.setValueAtTime(700*r,t);lp.frequency.exponentialRampToValueAtTime(5000*r,t+.4);
  tone(x,lp,t,330*r,.12,.03,.38,660*r,.38);
  tone(x,lp,t,495*r,.04,.03,.3,990*r,.38);
  tone(x,o,t+.3,1568*r,.05,.01,.3);
  const random=rand(21);
  for(let i=0;i<4;i++){
    const u=random();
    hit(x,o,t+.32+i/4*.12+u*.018,6400*r+u*1200,7,.015*(1-i/5.2),.004);
  }
});
export const checkout01 = cue(.636,(x,o,t,r)=>checkout(x,o,t,r,false));
export const checkout02 = cue(.502,(x,o,t,r)=>{
  foley(x,o,t,"tick",.4,1,r,601);
  checkout(x,o,t,r,true);
});
export const tapePeel = cue(.763,(x,o,t,r)=>{
  const random=rand(14),dur=.42;
  for(let i=0;i<90;i++){
    const u=random(), k=i/90, swell=Math.sin(Math.PI*Math.min(1,k*1.15))*.8+.2;
    hit(x,o,t+dur*(k+u*.6/90),(1300+u*1400)*r,1.6,.18*swell*(.6+u*.4),.004+u*.004);
  }
  noise(x,o,t,700*r,.9,.09,dur*.45,dur*.6,1600*r);
  foley(x,o,t+.44,"rubber",.45,1.15,r,4120);
});
