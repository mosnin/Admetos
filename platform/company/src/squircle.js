/*
 * Browser adaptation of squircle.js 1.0.1, Copyright (c) 2021 jhaemin.
 * MIT license, see squircle-LICENSE.txt. Revised for continuous corners and
 * responsive sizing. Emit a local mask per element so repeated navigation
 * and window resizes never leave a growing set of SVG definitions behind.
 */
(() => {
 'use strict';
 if(!('ResizeObserver' in window)||!CSS.supports('clip-path','path("M0 0L1 1Z")'))return;
 const selector='.smooth,textarea,.bg-chart-tooltip-background';
 const contrast=matchMedia('(prefers-contrast:more), (forced-colors:active)');
 // Radius is the un-smoothed corner radius. Blend a tangent arc with
 // shoulders at 60% smoothing. Only shrink the blend when a side is too short.
 function mask(w,h,r){
  const bound=Math.min(w,h)/2,R=Math.min(r,bound),smooth=Math.min(.6,bound/R-1);
  const p=(1+smooth)*R,angle=Math.PI/4*smooth;
  const arc=Math.SQRT2*R*Math.sin(Math.PI/4-angle);
  const k=R*Math.tan(angle/2),c=k*Math.cos(angle),d=k*Math.sin(angle);
  const b=(p-arc-c-d)/3,a=2*b;
  let path='M '+p+' 0';
  const next=['H '+(w-p),'V '+(h-p),'H '+p,'V '+p];
  for(let i=0;i<4;i++){
   const v=(x,y)=>[[x,y],[-y,x],[-x,-y],[y,-x]][i].join(' ');
   path+=' '+next[i]+' c '+v(a,0)+' '+v(a+b,0)+' '+v(a+b+c,d);
   path+=' a '+R+' '+R+' 0 0 1 '+v(arc,arc);
   path+=' c '+v(d,c)+' '+v(d,b+c)+' '+v(d,a+b+c);
  }
  return 'path("'+path+' Z")';
 }
 function apply(el,size){
  if(matchMedia('(forced-colors:active)').matches){
    el.style.removeProperty('clip-path');el.style.removeProperty('border-radius');return
  }
  const w=size?.inlineSize||el.offsetWidth,h=size?.blockSize||el.offsetHeight;
  if(!w||!h)return;
  const r=parseFloat(getComputedStyle(el).getPropertyValue('--curve'))*parseFloat(getComputedStyle(document.documentElement).fontSize);
  if(!r)return;
  el.style.borderRadius=r+'px';
  el.style.clipPath=mask(w,h,r);
 }
 const observer=new ResizeObserver(entries=>{for(const {target,borderBoxSize} of entries)apply(target,borderBoxSize?.[0])});
 const active=new Set();
 function refresh(){
   for(const el of active)if(!el.isConnected){observer.unobserve(el);active.delete(el)}
   for(const el of document.querySelectorAll(selector)){
    if(active.has(el))continue;
    active.add(el);observer.observe(el);
   }
 }
 function reflow(){for(const el of active)apply(el)}
 new MutationObserver(refresh).observe(document.body,{childList:true,subtree:true});
 new MutationObserver(reflow).observe(document.documentElement,{attributes:true,attributeFilter:['data-contrast','data-scale']});
 contrast.addEventListener?.('change',reflow);refresh();
})();
