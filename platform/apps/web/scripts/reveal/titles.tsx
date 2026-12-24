import React,{memo} from 'react'
import {createRoot} from 'react-dom/client'
import {flushSync} from 'react-dom'
import {GlowPullback} from '@snap/glow-pullback'
import {GlowMap} from '@snap/glow-map'
import {TaskStream} from '@snap/task-stream'
import {EmberReveal} from '@snap/ember-reveal'
import {Time} from './screen-clock'

// A fictional overnight brief. These twelve places live in the composition,
// never in the owner's accounts. Tokyo is the last city to come into focus.
const cities=[
 [-122.42,37.77],[-99.13,19.43],[-73.99,40.72],[-46.63,-23.55],[-.13,51.51],
 [2.35,48.86],[28.05,-26.2],[55.27,25.2],[72.87,19.08],[103.82,1.35],
 [151.21,-33.87],[139.69,35.69],
].map(([lon,lat],i)=>({lon,lat,at:46+4*i,rings:[51+4*i],peak:i===11?1:.91}))
const type='InterDisplay, sans-serif'
const fade=(a:number,b:number,t:number)=>{
 const p=Math.min(1,Math.max(0,(t-a)/(b-a)))
 return p*p*(3-2*p)
}
const World=memo(function World({frame,width,height}:{frame:number,width:number,height:number}){
 return <Time.Provider value={{frame,width,height,fps:24}}>
   <GlowMap background="transparent" floor="transparent" dot="#88ade0" dotOpacity={.74}
     glow="#a2ebff" flash="#76bcff" dotRadius={.575} southFade={.73}
     points={cities} speed={.88} ringEvery={38} feather={48}/>
 </Time.Provider>
})
function Sequence({ms:t,w,h,name}:{ms:number,w:number,h:number,name:string}){
 const compact=w/h<.91, size=Math.min(w*.072,h*.092,88)
 const mapWidth=Math.round(Math.min(w*(compact?1.43:1.22),h*(compact?1.52:1.425)))
 const mapHeight=Math.round(mapWidth*.54)
 const teamWidth=Math.round(Math.min(w*1.52,Math.max(w*.755,720),h*1.14,1100))
 const teamHeight=Math.round(teamWidth*392/714)
 const y=h*(compact?.336:.303)
 const heading=name?name+' leads three agents':'Three agents work overnight'
 const opening=fade(480,795,t)*(1-fade(2660,3160,t))
 const pins=fade(2840,3270,t)*(1-fade(7790,8420,t))
 const run=fade(3410,3720,t)*(1-fade(7630,7950,t))
 const answer=fade(8050,8370,t)*(1-fade(10930,11800,t))
 const slow=fade(2910,7380,t)
 // The map's projection puts Tokyo east of centre and just north of
 // the equator. Move the camera to the pulse as the light writes the answer.
 const dive=fade(7340,8490,t)**2
 const zoom=1.09-.12*slow+dive*2.9
 const driftX=-(190.72+40.77*139.69*Math.PI/180-198)/396*mapWidth*zoom*dive
 const driftY=(h*.42-y+.018*mapWidth*zoom)*dive
 const answerSize=Math.min(w*.18,h*.16,152)
 return <>
  {opening>0 && <section data-scene="glow-pullback" style={{position:'absolute',inset:0,opacity:opening}}>
   <div className="moment" style={{top:h*.444-size*1.22-12,opacity:fade(1220,1710,t)}}>Tonight, 11:48 PM</div>
   <div style={{position:'absolute',inset:'-12% 0 12%'}}>
    <Time.Provider value={{frame:Math.floor((t-480)*.06),width:w,height:h,fps:60}}>
     <GlowPullback text="Where should we launch?" color="#fafafa" accent="#74caff" glow="rgba(108,172,255,.18)"
         fontWeight={400} fontFamily={type} fontSize={size} wordEvery={7} background="transparent"/>
    </Time.Provider>
   </div>
  </section>}
  {pins>0 && <section data-scene="glow-map" style={{position:'absolute',top:y,left:'50%',width:mapWidth,height:mapHeight,
    opacity:pins,transform:'translate(-50%,-50%) translate3d('+driftX+'px,'+driftY+'px,0) perspective('+mapWidth*1.45+'px) rotateX('+(11-8*slow)+'deg) scale('+zoom+')'}}>
    <World frame={Math.floor((t-2840)*.024)} width={mapWidth} height={mapHeight}/>
  </section>}
  {run>0 && <section data-scene="task-stream" style={{position:'absolute',left:'50%',top:h*(compact?.628:.72),width:teamWidth,height:teamHeight,
     transform:'translate(-36.8%,-50%)',opacity:run}}>
   <Time.Provider value={{frame:Math.floor((t-3410)*.06),width:teamWidth,height:teamHeight,fps:60}}>
    <TaskStream title={heading} chevron={false} steps={['Research compares demand','Finance models costs','Strategy ranks 12 cities']}
      speed={1.88} background="transparent" titleColor="#a7c5de" inkColor="#fafafa" railColor="#485d70"
      accent="#90c5ff" shimmerColor="#75c6ff" flashColor="#e9faff" glowColor="#3d9aff"/>
   </Time.Provider>
  </section>}
  {answer>0 && <section data-scene="ember-reveal" style={{position:'absolute',inset:0,opacity:answer}}>
    <div style={{position:'absolute',inset:'-8% 0 8%'}}>
     <Time.Provider value={{frame:Math.floor((t-8050)*.06),width:w,height:h,fps:60}}>
       <EmberReveal text="Tokyo." fontFamily={type} fontSize={answerSize*1280/w} fontWeight={400}
          letterSpacing={-.042} background="transparent" color="#fafafa" hot="#ffffff"
          halo="#152033" accent="#7fc5ff" speed={.84} delay={0}/>
     </Time.Provider>
    </div>
    <div className="moment" style={{top:h*.42-answerSize*.87-10,opacity:fade(8150,8570,t)}}>Tomorrow, 6:00 AM</div>
    <div className="reason" style={{top:h*.42+answerSize*.63,opacity:fade(8780,9290,t)}}>
      The highest demand at the lowest launch cost.
    </div>
  </section>}
 </>
}

export function mountTitles(host:HTMLElement,agent:string){
 const root=createRoot(host)
 const name=agent?.trim()||''
 const ctx=document.createElement('canvas').getContext('2d')
 if(ctx)ctx.font='600 22.6px InterDisplay,sans-serif'
 const label=name && ctx && ctx.measureText(name).width<140?name:''
 let last=-1,width=0,height=0
 return {
   draw(ms:number,w:number,h:number){
     const slot=Math.floor(ms*.06)
     if(slot===last && w===width && h===height)return
     last=slot;width=w;height=h
     flushSync(()=>root.render(<Sequence ms={ms} w={w} h={h} name={label}/>))
   },
   dispose(){root.unmount()}
 }
}
