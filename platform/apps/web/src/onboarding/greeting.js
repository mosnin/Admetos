import {night} from './night.js'
import {clearFaces, colors, renderFace} from './agent.js'
import {text} from './marks.js'

export async function greet({person,agent,open,mountField}){
 const sheet=document.createElement('link')
 sheet.rel='stylesheet'
 sheet.href=new URL('./reveal.css',import.meta.url).href
 const styled=new Promise(resolve=>{sheet.onload=()=>resolve(true);sheet.onerror=()=>resolve(false)})
 document.head.append(sheet)
 if(!await styled||document.hidden)return
 const reduced=matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches
 const popup=document.createElement('dialog')
 popup.className='orbit-greeting'
 popup.setAttribute('aria-labelledby','greeting-title')
 popup.setAttribute('aria-describedby','greeting-message')
 const prompt=agent?'You decide what '+text(agent.name)+' can access and when it can act.':'Start with one agent and give it a goal.'
 popup.innerHTML='<div class="greeting-art" aria-hidden="true"><canvas></canvas><canvas class="near-horizon"></canvas><div class="greeting-face"></div></div>'+
   '<div class="greeting-copy"><h2 id="greeting-title">Welcome'+(person?', '+text(person):'')+'.</h2>'+
   '<p id="greeting-message">'+prompt+'</p><form method="dialog"><button autofocus type="submit" value="agents">'+
   (agent?'View agents':'Create an agent')+'</button></form></div>'
 document.body.append(popup)
 let earth,destroy
 const close=()=>{popup.remove();clearFaces();earth?.destroy();destroy?.();sheet.remove()}
 try {
  const face=popup.querySelector('.greeting-face')
  if(agent)renderFace(face,Math.max(0,colors.findIndex(c=>c.name===agent.color)),96,!reduced)
  else face.innerHTML='<img alt="" src="/admetos-mark-96.png" width="74" height="74">'
  popup.onclose=()=>{close();if(popup.returnValue==='agents')open()}
  popup.onclick=e=>{
   if(e.target!==popup)return
   const r=popup.getBoundingClientRect()
   if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)popup.close()
  }
  popup.showModal()
  destroy=mountField(popup.querySelector('canvas'))
  earth=night(popup.querySelector('.near-horizon'));earth.set(1)
 } catch {close()}
}
