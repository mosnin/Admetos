import React, {createContext, useContext} from 'react'
export {Easing,interpolate,getRemotionEnvironment} from 'remotion'
export const Time = createContext(0)
export const useCurrentFrame = () => useContext(Time)
export function AbsoluteFill({style, ...props}:React.HTMLAttributes<HTMLDivElement>) {
  return <div {...props} style={{position:'absolute',inset:0,display:'flex',flexDirection:'column',...style}}/>
}
