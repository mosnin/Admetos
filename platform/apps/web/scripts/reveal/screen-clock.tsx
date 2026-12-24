import React, {createContext, useContext} from 'react'
export {Easing,interpolate,getRemotionEnvironment} from 'remotion'
export const Time = createContext({frame:0, fps:60, width:1280, height:720})
export const useCurrentFrame = () => useContext(Time).frame
export const useVideoConfig = () => useContext(Time)
// These notify the offline renderer. In a live document the font promise
// still resolves, but there is no render queue that should stall navigation.
export const delayRender = (_label?:string) => 0
export const continueRender = (_handle:number) => {}
export function AbsoluteFill({style,...props}:React.HTMLAttributes<HTMLDivElement>){
 return <div style={{position:'absolute',inset:0,display:'flex',flexDirection:'column',...style}} {...props}/>
}
