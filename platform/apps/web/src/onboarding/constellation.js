// Geometry in camera space. Small groups follow the same orbits as the
// first agent. At the orchestral crest their routes resolve into one world.
export const clamp=x=>Math.max(0,Math.min(1,x))
export const sweep=(a,b,x)=>{const u=clamp((x-a)/(b-a));return u*u*(3-2*u)}
const {sin,cos,PI}=Math,T=PI*2
function halo() {
 const surface=document.createElement('canvas')
 surface.width=surface.height=96
 const p=surface.getContext('2d'),g=p.createRadialGradient(48,48,0,48,48,48)
 for(const [r,c] of [[0,'#fff'],[.066,'#dcf5ffed'],[.148,'#8ad7ff91'],[.31,'#5897ff38'],[.60,'#335cff10'],[1,'#254dff00']])g.addColorStop(r,c)
 p.fillStyle=g;p.fillRect(0,0,96,96);return surface
}
export function constellation(canvas){
 const ctx=canvas.getContext('2d',{alpha:true})
 if(!ctx)return ()=>{}
 const star=halo()
 let width=0,height=0,seed=1317
 const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
 const stars=Array.from({length:275},()=>[rand()-.5,rand()-.5,rand(),rand()])
 const n=1250, field=[]
 // Golden-angle points, spun as a rigid sphere, with a traveling pulse in latitude.
 for(let i=0;i<n;i++){
  const y=2*(i+.5)/n-1,k=Math.sqrt(1-y*y),a=i*2.39996323
  field.push([k*cos(a),y,k*sin(a),rand(),rand()])
 }
 const glow=(x,y,d,a)=>{
  if(a<.004||d<.1)return
  ctx.globalAlpha=Math.min(1,a)
  ctx.drawImage(star,x-d/2,y-d/2,d,d)
 }
 function orbit(x,y,r,tilt,slant,t,amount,hue,depth=0) {
  if(amount<.001)return
  ctx.save();ctx.translate(x,y);ctx.rotate(slant)
  const h=r*tilt
  const rail=ctx.createLinearGradient(-r,0,r,0)
  rail.addColorStop(0,hue+'6a');rail.addColorStop(.27,hue+'2b')
  rail.addColorStop(.52,hue+'03');rail.addColorStop(.78,hue+'47');rail.addColorStop(1,hue+'a4')
  ctx.strokeStyle=rail
  for(let i=-4;i<=4;i++){
   const off=i*.003*r
   ctx.beginPath()
   ctx.ellipse(0,0,r+off,h+off*.35,i*.004,0,T)
   ctx.globalAlpha=amount*(i===0?.84:.16);ctx.lineWidth=i===0?.88:.5;ctx.stroke()
  }
  for(let j=0;j<3;j++){
   const a=t+T*j/3,b=sin(a),near=.5+.5*b
   const X=r*cos(a),Y=h*b
   const opacity=amount*(.24+.76*near)
   ctx.beginPath();ctx.ellipse(0,0,r,h,0,a-.4,a)
   const streak=ctx.createLinearGradient(r*cos(a-.4),h*sin(a-.4),X,Y)
   streak.addColorStop(0,hue+'00');streak.addColorStop(1,'#def7ff')
   ctx.globalAlpha=opacity;ctx.strokeStyle=streak;ctx.lineWidth=.7+near*.65;ctx.stroke()
   glow(X,Y,13+near*33+depth*7,opacity)
  }
  ctx.restore()
 }
 function bridge(X,Y,R,when,power,dir) {
  if(power<.001)return
  const u=clamp(when),cx=.42*X-dir*.1*R,cy=.32*Y+dir*.17*R
  const x=t=>2*(1-t)*t*cx+t*t*X,y=t=>2*(1-t)*t*cy+t*t*Y
  const trail=ctx.createLinearGradient(0,0,X,Y)
  trail.addColorStop(0,'#7a93ff06');trail.addColorStop(.62,'#70cfff9e');trail.addColorStop(1,'#a3ccff25')
  ctx.strokeStyle=trail;ctx.lineWidth=1
  for(let j=-2;j<=2;j++){
   ctx.globalAlpha=power*(j===0?.85:.19)
   ctx.beginPath();ctx.moveTo(0,0);ctx.quadraticCurveTo(cx*u,cy*u+j*R*.033,x(u),y(u));ctx.stroke()
  }
  for(let i=0;i<3;i++){
   const p=(when*.68+i/3)%1
   if(p<u)glow(x(p),y(p),i===1?36:20,power*sin(PI*p))
  }
 }
 return function paint(t,w,h,cx,cy,R,peers){
  if(width!==w||height!==h){
   width=w;height=h
   const dpr=Math.min(devicePixelRatio||1,2,Math.sqrt(2050000/(w*h)))
   canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr)
   ctx.setTransform(dpr,0,0,dpr,0,0)
  }
  ctx.clearRect(0,0,w,h);ctx.save();ctx.translate(cx,cy)
  const rise=sweep(.18,2,t),team=sweep(2.54,4.12,t)
  const wide=sweep(4.68,7.74,t),fold=sweep(9.66,11.72,t)
  const pulse=sweep(6.4,7.62,t)*(1-sweep(7.62,9.34,t))
  const scale=1-.94*fold
  ctx.globalCompositeOperation='lighter'
  const slip=1+.05*t+.45*wide+fold
  for(const [X,Y,Z,q] of stars){
   const sx=X*w*(1+Z*(slip-1)),sy=Y*h*(1+Z*(slip-1))
   const a=rise*(.16+.8*Z)*(.68+.26*sin(t*1.12+q*30))*(1-fold)
   if(Math.abs(sx)>w*.53||Math.abs(sy)>h*.52)continue
   if(q>.9)glow(sx,sy,5+Z*7,a)
   else {ctx.fillStyle='#bcd6f3';ctx.globalAlpha=a*.64;ctx.fillRect(sx,sy,.5+Z,.5+Z)}
  }
  glow(0,0,R*(2.2+3*wide)*scale,rise*(.4+.45*pulse))
  const r=R*(.46+.18*rise+.56*team-.23*wide)*scale
  orbit(0,0,r*1.32,.288+.09*cos(t*.67),-.24+.08*sin(t*.57),t*.75,rise*(1-fold),'#91c9ff')
  orbit(0,0,r*1.13,.45+.13*sin(t),.36-.11*cos(t*.82),t*.69+2,rise*.78*(1-fold),'#918aff')
  for(let i=0;i<peers.length;i++){
   const [x,y,opacity]=peers[i],dir=i%2===0?1:-1
   bridge(x,y,R,Math.max(0,t*1.54-3.75-.41*i),opacity,dir)
   glow(x,y,.84*R,opacity*.49)
   orbit(x,y,R*.267,.41,dir*.48,t*1.12+i,opacity*.73,'#7cb1fc')
  }
  if(t>4.15&&fold<.999){
   const spin=.33*t+wide*1.25,cs=cos(spin),sn=sin(spin),rot=.31+.27*sin(t*.5),cc=cos(rot),ss=sin(rot)
   const k=R*(.52+.43*wide+.075*pulse)*scale
   const sweepTime=sweep(4.14,7.67,t), intensity=sweep(4.14,6.75,t)*(1-fold)
   const points=[]
   ctx.fillStyle='#bcddfc'
   for(let i=0;i<n;i++) {
    const [X,Y,Z,q,l]=field[i]
    if(sweepTime<q*.84)continue
    const a=sweep(q*.84,q*.84+.16,sweepTime)
    const xx=X*cs+Z*sn,z=-X*sn+Z*cs,depth=1/(1-z*.17)
    const orbit=k*a*depth*(.981+.027*sin(t*3+Y*9)+.028*l)
    const x=(xx*cc+Y*ss)*orbit,y=(Y*cc-xx*ss)*orbit
    const energy=Math.pow(Math.max(0,cos(6*Y+xx*2.4-t*2)),5)
    const power=(.48+.44*z)*(.22+.63*l+.15*energy)*intensity*a
    const d=(.53+depth*.49+l*.94)*Math.min(1,R/156)
    ctx.globalAlpha=power
    ctx.fillRect(x-d/2,y-d/2,d,d)
    if(l>.937||energy>.6&&l>.68)glow(x,y,(10+l*9)*(1+energy*.59),power)
    points[i]=[x,y,power]
   }
   // Fibonacci neighbors give a geodesic lattice that turns with the lights.
   ctx.lineWidth=.57;ctx.strokeStyle='#95c9ff'
   for(const j of [21,34,55]){
    ctx.globalAlpha=intensity*(j===55?.125:.09)
    ctx.beginPath()
    for(let i=j;i<n;i++){
     const a=points[i-j],b=points[i]
     if(!a||!b||a[2]+b[2]<.44||Math.abs(a[1]-b[1])>k*.23)continue
     ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1])
    }
    ctx.stroke()
   }
   for(let i=0;i<6;i++){
    const angle=i*PI/6+.24*spin
    orbit(0,0,k*(1.025+.05*(i%3)),.46+.31*sin(t*.75+i*2),angle,t*.84+i*3,intensity*.71,i%2?'#76ddfa':'#aa9cff',1)
   }
   // Refracted ribbons share a single moving waist, then gather back in the face.
   if(wide>0){
    const edge=R*(1.6+.8*wide)*scale
    const ramp=ctx.createLinearGradient(-edge,0,edge,0)
    for(const [p,c] of [[0,'#385dff00'],[.155,'#5a86ffab'],[.27,'#97d9fff0'],[.42,'#6d9fff11'],[.5,'#7bb9ff00'],[.64,'#628dff20'],[.78,'#a2eeffef'],[.87,'#7c8dffc0'],[1,'#787bff00']])ramp.addColorStop(p,c)
    ctx.strokeStyle=ramp
    for(let b=0;b<2;b++) {
     ctx.save();ctx.rotate((b?-.265:.24)+.12*sin(t*.53))
     for(let i=0;i<34;i++){
      const q=i/33,A=R*(.37+.4*q)*scale
      const dy=A*sin(t*.92+q*1.72+b*1.35)
      ctx.globalAlpha=wide*(1-fold)*(.036+.13*Math.pow(q,3)+.032*pulse)
      ctx.lineWidth=.5+q*.57;ctx.beginPath();ctx.moveTo(-edge,dy)
      ctx.bezierCurveTo(-edge*.56,-A*1.95,-edge*.28,A*1.44,0,-dy*.34)
      ctx.bezierCurveTo(edge*.32,-A*1.48,edge*.69,A*1.76,edge,-dy)
      ctx.stroke()
     }
     ctx.restore()
    }
   }
   const blast=sweep(7.16,7.73,t)*(1-sweep(7.74,8.75,t))
   if(blast>0){
    ctx.save();ctx.scale(1,.056)
    glow(0,0,w*2,blast*.68);ctx.restore()
    glow(0,0,k*1.55,blast*.96)
   }
  }
  ctx.restore()
 }
}
