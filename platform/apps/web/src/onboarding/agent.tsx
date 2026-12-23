import {createRoot,type Root} from 'react-dom/client'
import {AgentFace} from '../components/orb/agent-face'
import {ORB_PALETTE} from '../components/orb/palette'
export const colors=ORB_PALETTE
const faces=new Map<HTMLElement,Root>()
export function renderFace(el:HTMLElement,index:number,size:number,live=true){
 let root=faces.get(el)
 if(!root){root=createRoot(el);faces.set(el,root)}
 root.render(<AgentFace seed="first_agent" color={colors[index]?.name} size={size} live={live} state="idle"/>)
}
export function clearFaces(){
 for(const [el,face] of faces)if(!el.isConnected){face.unmount();faces.delete(el)}
}
