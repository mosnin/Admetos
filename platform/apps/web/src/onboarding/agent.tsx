import {createRoot,type Root} from 'react-dom/client'
import Orb from '../components/orb/orb'
import {ORB_PALETTE} from '../components/orb/palette'

export const colors=ORB_PALETTE
const mounted=new Map<HTMLElement,Root>()

// Preserve the identity stored by Accounts. The middle of the glass is
// dark so the two moving colours read clearly against the account horizon.
export function renderOrb(el:HTMLElement,index:number,size:number,live=true) {
 const {a,b,c}=colors[index]??colors[0]!
 el.style.setProperty('--orb-a',a)
 el.style.setProperty('--orb-b',b)
 el.style.setProperty('--orb-c',c)
 el.style.setProperty('--orb-px',size+'px')
 if(size<60) {
   el.classList.add('orb-paint')
   return
 }
 let root=mounted.get(el)
 if(!root){root=createRoot(el);mounted.set(el,root)}
 root.render(<div className="orb-lens">
  <Orb size={size} paused={!live} colors={['#030612',a,b,c]}
    duration={15} rim={1.28} specular={.062} flow={.63} shift={.27}
    turbulence={.42} balance={.42} refraction={.12} blobScale={2.38}
    shading={.008} glow={.52} grain={.19} aberration={.5} inner={.27}/>
  </div>)
}
export function releaseOrbs(){
 for(const [el,root] of mounted)if(!el.isConnected){root.unmount();mounted.delete(el)}
}
