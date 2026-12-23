import {night} from './night.js'
import {brand,avatar} from './marks.js'
import {initials,chosen} from './account.js'
export const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const frame=document.getElementById('frame'), world=document.getElementById('world')
const globe=night(world.querySelector('canvas'))
let target=null,t=.09,id=0,dragging=false
function set(amount){t=Math.min(1,Math.max(0,amount));globe.set(t)}
export function sunrise(to,duration=980){
 cancelAnimationFrame(id)
 const from=t,start=performance.now()
 if(reduced.matches||Math.abs(t-to)<.003)return set(to)
 function step(now){
  const x=Math.min(1,Math.max(0,(now-start)/duration))
  set(from+(to-from)*(1-Math.pow(1-x,3)))
  if(x<1)id=requestAnimationFrame(step)
 }
 id=requestAnimationFrame(step)
}
function place(){
 if(!target?.isConnected)return
 const {width,height,top,left}=target.getBoundingClientRect(),f=frame.getBoundingClientRect()
 const w=width
 const h=Math.max(height*2.04,Math.min(width*.5,frame.offsetHeight*.87))
 const center=top-f.top+height*(frame.dataset.screen==='identity'?.47:.6)
 const before=world.getBoundingClientRect()
 const x=left-f.left+width/2-w/2, y=center-h*.45
 if([x,y,w,h].every((v,k)=>Math.abs(v-parseFloat(world.style[['left','top','width','height'][k]]))<.5))return
 const shift=world.style.width&&!reduced.matches&&w&&h&&before.width&&before.height
 world.getAnimations().forEach(anim=>anim.cancel())
 Object.assign(world.style,{left:x+'px',width:w+'px',height:h+'px',top:y+'px'})
 if(shift)world.animate([{transform:'translate('+(before.left-f.left-x)+'px,'+(before.top-f.top-y)+'px) scale('+(before.width/w)+','+(before.height/h)+')'},{transform:'none'}],{duration:820,easing:'cubic-bezier(.22,1,.36,1)'})
}
const observer=new ResizeObserver(place)
window.addEventListener('resize',place)
export function showSky(to,duration){
 observer.disconnect();target=document.querySelector('.vista')
 if(!target){world.hidden=true;return}
 world.hidden=false;observer.observe(target);observer.observe(frame)
 place();sunrise(to,duration)
}
export function emblem(state,role){
 const agent=role==='agent'||(role==='ready'&&state.addAgent)
 const core=agent?'<div class="face-slot" data-live></div>':avatar(initials(state.name))
 return '<div class="orrery '+(agent?'has-face':'')+'"><div class="disk">'+core+'</div><div class="satellites"></div></div>'
}
const positions={
 1:[[.78,.32]],
 2:[[.205,.59],[.79,.33]],
 3:[[.176,.56],[.75,.27],[.82,.60]],
 4:[[.18,.58],[.255,.235],[.75,.25],[.838,.56]],
 5:[[.166,.59],[.245,.24],[.755,.245],[.85,.565],[.494,.11]]
}
export function trackConnections(state){
 const slot=document.querySelector('.satellites')
 if(!slot)return
 const enabled=chosen(state).map(x=>x.id)
 for(const item of Array.from(slot.children)){
  if(!enabled.includes(item.dataset.id)){
   if(reduced.matches){item.remove();continue}
   item.animate([{opacity:1},{opacity:0,scale:'.25'}],{duration:210,fill:'both'}).onfinish=()=>item.remove()
   item.removeAttribute('data-id')
  }
 }
 enabled.forEach((key,k)=>{
  const [x,y]=positions[enabled.length][k]
  let el=slot.querySelector('[data-id="'+key+'"]')
  if(!el){
   el=document.createElement('div');el.dataset.id=key;el.className='satellite'
   el.innerHTML=brand(key,46)
   slot.append(el)
   if(!reduced.matches)el.animate([{opacity:0,translate:'0 24px',scale:'.44'}, {opacity:1,translate:'0 0',scale:'1'}],{duration:510,delay:65*k,easing:'cubic-bezier(.18,.74,.26,1)',fill:'backwards'})
  }
  el.style.cssText='left:'+100*x+'%;top:'+100*y+'%;--lag:-'+(k+1)*1.8+'s'
 })
}
export function lift(amount){
 const holder=frame.dataset.screen==='ready'?frame:null
 if(!holder||reduced.matches)return
 if(amount===0){
   dragging=false;holder.style.removeProperty('--lift');sunrise(.94,440);return
 }
 if(!dragging){cancelAnimationFrame(id);dragging=true}
 set(.94+amount*.06)
 holder.style.setProperty('--lift',String(amount))
}

export function fly(amount){globe.fly?.(amount)}
