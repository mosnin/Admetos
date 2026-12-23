import {handoff} from './reveal.mjs'
import {sweep,constellation} from './constellation.js'
import {reduced,fly,sunrise} from './sky.js'
import {renderFace,clearFaces,colors} from './agent.js'
import {text} from './marks.js'
import {first} from './account.js'

let track,typography,opener
const $=q=>document.querySelector(q)
const frame=$('#frame')
const quiet=matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
export function warm(){
 if(quiet.matches)return
 import('./titles.js').then(module=>{typography=module}).catch(()=>{})
 if(!navigator.connection?.saveData){
  try{track=new Audio(new URL('arrival.m4a',import.meta.url).href);track.preload='auto';track.load()}catch{}
 }
}
const roles=['Research','Design','Engineering','Operations']
const offsets=[[-1,-.37],[1,-.55],[-.79,.59],[.91,.50]]
function stage(s){
 const disk=$('.orrery .disk'),source=disk.getBoundingClientRect()
 const ratio=getComputedStyle(disk).getPropertyValue('--ratio')
 const originalSize=Number.parseFloat(getComputedStyle(disk).width)
 const world=$('#world'),oldWorld=world.getBoundingClientRect()
 const startX=source.left+source.width/2,startY=source.top+source.height/2
 const horizon=oldWorld.y+oldWorld.height*.433
 const el=document.createElement('div')
 el.className='reveal-plane';el.setAttribute('aria-hidden','true')
 el.innerHTML='<canvas class="paths"></canvas><div class="reveal-title"></div>'+
  roles.map(label=>'<div class="partner"><div></div><span>'+label+'</span></div>').join('')+
  '<span class="origin-name" dir="auto">'+text(s.addAgent?s.agentName:first(s.name))+'</span>'
 document.body.append(el)
 let ribbon
 try{ribbon=constellation(el.querySelector('canvas'))}catch{el.remove();throw Error('Unavailable canvas')}
 const title=el.querySelector('.reveal-title')
 const name=el.querySelector('.origin-name')
 const peers=Array.from(el.querySelectorAll('.partner'))
 peers.forEach((peer,i)=>renderFace(peer.firstElementChild,(s.orb+[1,3,6,7][i])%colors.length,60,false))
 const main=$('#frame .ac-main'),vista=$('#frame .vista')
 disk.style.setProperty('--ratio',ratio)
 disk.style.setProperty('--orb',originalSize+'px')
 disk.style.animation='none'
 el.append(disk)
 let titles,failed=false,last=''
 function fallback(t){
  const copy=t<3.1?(s.addAgent?'One agent.':'Start with one agent.'):t<6.36?'Many minds. One goal.':'An entire organization.'
  const rest=t>=8.36?'Yours to direct.':''
  if(last===copy+rest)return
  title.innerHTML='<div class="reveal-lead plain">'+copy+'</div>'+(rest?'<div class="reveal-payoff plain">'+rest+'</div>':'')
  last=copy+rest
 }
 frame.inert=true
 document.body.classList.add('in-orbit')
 document.title='Admetos'
 const note=document.createElement('div')
 note.setAttribute('role','status');note.className='orbit-announcement'
 document.body.append(note)
 note.textContent='Opening your workspace. Admetos brings a team of agents together around your goal.'
 sunrise(1,1720)
 opener=()=>{
  try{titles?.dispose()}catch{}
  note.remove();el.remove();clearFaces()
  document.body.classList.remove('in-orbit')
  for(const node of [main,vista,world,frame])for(const key of ['opacity','translate','filter'])node.style.removeProperty(key)
  frame.inert=false;fly(0);opener=null
 }
 return {
  draw(ms){
   const t=ms*.001,w=el.clientWidth,h=el.clientHeight
   const move=sweep(0,1.88,t),assembling=sweep(2.64,4.2,t),wide=sweep(4.76,7.77,t),close=sweep(9.9,11.68,t)
   const vanish=sweep(10.91,11.91,t)
   const centerY=h*(.526+.01*assembling+.011*wide-.112*close)
   const cx=(1-move)*startX+move*w*.5,cy=(1-move)*startY+move*centerY
   const R=Math.min(w*.311,h*.227,360)
   const gain=move*(h*.851-horizon)+h*(.026*assembling-.078*wide-.11*close)
   world.style.translate='0 '+gain+'px';fly(wide)
   main.style.opacity=String(1-sweep(0,.47,t))
   main.style.translate='0 '+(-20*sweep(0,.48,t))+'px'
   vista.style.opacity=String(1-sweep(.05,1,t))
   frame.style.opacity=String(1-vanish)
   const sizing=(1-move)+move*Math.min(1.19,R*(.70-.28*assembling-.095*wide+.22*close)/(s.addAgent?160*Number(ratio):originalSize))
   disk.style.transform='translate3d('+cx+'px,'+cy+'px,0) scale('+sizing+')'
   const caption=(s.addAgent?160*Number(ratio):originalSize)*sizing*.51+12
   name.style.transform='translate('+cx+'px,'+(cy+caption)+'px) translateX(-50%)'
   name.style.opacity=String(sweep(1.23,1.77,t)*(1-sweep(2.61,3.13,t)))
   const coords=peers.map((peer,i)=>{
    const q=sweep(2.56+.29*i,3.81+.29*i,t)
    const [x,y]=offsets[i],f=sweep(5.17+.1*i,6.36+.1*i,t)
    const k=Math.min(1.04,R*.30/60)*(.4+.6*q)*(1-.52*f)
    const a=sweep(.45,.95,q)*(1-f)
    const dx=R*(x*(q+.19*f)+.047*Math.sin(t+.7*i)),dy=R*(q*y+.064*Math.cos(.73*t+i*2))
    peer.style.transform='translate('+(cx+dx)+'px,'+(cy+dy)+'px) scale('+k+')'
    peer.style.opacity=String(a)
    peer.lastElementChild.style.opacity=String(sweep(.78,1,q)*(1-sweep(0,.34,f)))
    peer.lastElementChild.style.transform='scale('+Math.min(1.85,1/k)+')'
    return [dx,dy,a]
   })
   ribbon(t,w,h,cx,cy,R,coords)
   title.style.top=(h*(.219-.054*sweep(5.78,7.08,t)))+'px'
   title.style.opacity=String(sweep(.46,.78,t)*(1-sweep(10.48,11.26,t)))
   title.style.transform='translateY('+(-15*close)+'px)'
   if(typography&&!failed){
    try{
     if(!titles){title.replaceChildren();titles=typography.mountTitles(title,s.addAgent)}
     titles.draw(ms,w,h)
    }catch{failed=true;titles?.dispose();titles=null;last=''}
   }
   if(!titles)fallback(t)
   el.style.opacity=String(1-vanish)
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
