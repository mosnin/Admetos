import {handoff} from './reveal.mjs'
import {reduced,fly,sunrise} from './sky.js'
import {releaseOrbs} from './agent.js'
import {first} from './account.js'

let track,motion,opener
const $=q=>document.querySelector(q)
const frame=$('#frame')
const quiet=matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
export function warm(){
 if(quiet.matches)return
 if(!motion)import('./titles.js').then(module=>{motion=module}).catch(()=>{})
 if(!navigator.connection?.saveData){
  try{track=new Audio(new URL('arrival.m4a',import.meta.url).href);track.preload='auto';track.load()}catch{}
 }
}
function fade(a,b,t){
 const u=Math.max(0,Math.min(1,(t-a)/(b-a)))
 return u*u*(3-2*u)
}
// Keep the real account horizon. The licensed scenes own the question,
// the comparison, the three responses and the answer. No stand-in slides.
function stage(s){
 const disk=$('.orrery .disk'),source=disk.getBoundingClientRect()
 const world=$('#world'),globe=world.getBoundingClientRect()
 const main=$('#frame .ac-main'),vista=$('#frame .vista')
 const el=document.createElement('div')
 el.className='reveal-plane';el.setAttribute('aria-hidden','true')
 el.innerHTML='<div class="night-light"></div><div class="reveal-title"></div>'
 const layers=el.querySelector('.reveal-title'), light=el.querySelector('.night-light')
 document.body.append(el)
 const slot=disk.querySelector('.orb-slot')
 if(slot)slot.style.setProperty('--ratio',getComputedStyle(slot).getPropertyValue('--ratio'))
 disk.style.setProperty('--orb',getComputedStyle(disk).width)
 disk.style.animation='none'
 el.prepend(disk)
 const note=document.createElement('div')
 note.setAttribute('role','status');note.className='orbit-announcement'
 note.textContent='Imagine asking where to launch next. Your agents compare demand and costs overnight and recommend a city by morning.'
 document.body.append(note)
 frame.inert=true
 document.body.classList.add('in-orbit')
 document.title='Admetos'
 let scene,day=false
 const start=source.top+source.height*.5
 const limb=globe.y+globe.height*.433
 const size=slot?(slot.getBoundingClientRect().width||source.width):source.width
 opener=()=>{
  try{scene?.dispose()}catch{}
  note.remove();el.remove();releaseOrbs()
  document.body.classList.remove('in-orbit')
  for(const node of [main,vista,world,frame])for(const key of ['opacity','translate','filter'])node.style.removeProperty(key)
  frame.inert=false;fly(0);sunrise(1,360);opener=null
 }
 sunrise(.04,1570)
 return {
  draw(ms){
   const w=el.clientWidth,h=el.clientHeight
   const rise=fade(0,1580,ms),go=fade(2210,3140,ms),remain=fade(7330,9640,ms)
   const dissolve=fade(11010,11985,ms)
   if(!day&&ms>7800){day=true;sunrise(1,2120)}
   fly(.86*remain)
   world.style.translate='0 '+((h*(.77+.21*go-.296*remain)-limb)*rise)+'px'
   world.style.opacity=String(1-.8*go+.8*remain)
   main.style.opacity=String(1-fade(0,395,ms))
   main.style.translate='0 '+(-15*fade(0,450,ms))+'px'
   vista.style.opacity=String(1-fade(0,590,ms))
   frame.style.opacity=String(1-dissolve)
   const atY=start*(1-rise)+rise*h*(.63-.085*go)
   const diameter=Math.min(120,w*.241,h*.148)
   const magnify=1+(diameter/size-1)*rise+go*.33
   disk.style.transform='translate3d('+(w*.5)+'px,'+atY+'px,0) scale('+magnify+')'
   disk.style.opacity=String(1-fade(2380,3000,ms))
   if(ms>3040&&disk.isConnected){disk.remove();releaseOrbs()}
   disk.style.filter=go?'blur('+(go*16)+'px)':'none'
   light.style.opacity=String(fade(2160,3300,ms)*(1-fade(7590,9000,ms)))
   el.style.opacity=String(1-dissolve)
   if(!scene&&motion)scene=motion.mountTitles(layers,s.addAgent?s.agentName:'')
   if(scene)scene.draw(ms,w,h)
   else if(ms>700)throw new Error('Motion source unavailable')
  },
  dispose(){opener?.()}
 }
}
export function arrive(s,ticket,enter){
 handoff({ticket,duration:12000,visible:document,reduced:quiet,audio:track,present:()=>stage(s),
  enter:reason=>{
   try{opener?.()}catch{}
   frame.style.opacity='0'
   if(reason==='complete'||reason==='reduced'){
    try{
     sessionStorage.setItem('admetos.arrived.v1', JSON.stringify({
      subject:ticket.subject, workspace:ticket.workspace, expires:Date.now()+30000,
      first:first(s.name), agent:s.agentId||null
     }))
    }catch{}
   }
   enter()
  }
 })
}
