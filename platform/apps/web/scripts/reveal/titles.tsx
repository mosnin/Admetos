import React from 'react'
import {createRoot} from 'react-dom/client'
import {flushSync} from 'react-dom'
import {Manifesto} from '@snap/manifesto'
import {WordSettle} from '@snap/word-settle'
import {Time} from './screen-clock'

// The account page supplies the canvas, type and the clock. Keep the measured
// SnapCN motion inside each beat. Do not mount a second media transport.
export function mountTitles(host:HTMLElement, hasAgent:boolean) {
  const root = createRoot(host)
  const ink = '#fafafa', ice = '#bce5fd'
  let last = -1, previousWidth = 0
  return {
    draw(time:number, width:number, height:number) {
      const frame = Math.max(0, Math.floor((time - 460) * .03))
      if (frame === last && previousWidth === width) return
      last = frame
      previousWidth = width
      const size = Math.min(78, width * .088, height * .094)
      const second = 79, third = 177
      const f = Math.min(frame - second,third - frame)
      const opacity = frame < second ? Math.min(1,(second-frame)/6) :
          frame < third ? Math.min(1,f/4) : Math.min(1,(frame-third)/5)
      flushSync(()=>root.render(<>
        <div className="reveal-lead" style={{opacity}}>
          <Time.Provider value={frame}>
            <Manifesto mode="dark" lineOne={hasAgent?'One agent.':'Start with one agent.'}
              lineTwo="Many minds. One goal." lineThree="An entire organization."
              color={ink} fontSize={size} payoffSize={size*.935} fontWeight={400}
              edgeColor="#65b3ff" edgeMidColor={ice} secondBeat={second} thirdBeat={third}
              wipeDuration={29} introDuration={18} pushScale={1.055}
              enterDistance={size*.46} enterWordGap={size*.16} enterDecay={.844} restOffset={0}
              exitScale={.86} zoomFrom={1.11} zoomDecay={.886} />
          </Time.Provider>
        </div>
        {frame>=237 && <div className="reveal-payoff" style={{top:size*.95,opacity:Math.min(1,(frame-237)/7)}}>
          <Time.Provider value={frame-237}>
            <WordSettle text="Yours to direct." fontSize={Math.round(size*.69)} color={ice}
              accent="#6598ed" background="transparent" wordEvery={6} settleLead={5} settleSpeed={.83}/>
          </Time.Provider>
        </div>}
      </>))
    },
    dispose(){ root.unmount() }
  }
}
