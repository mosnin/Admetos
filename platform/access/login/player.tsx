import {createRoot} from 'react-dom/client';
import {Player,type PlayerRef} from '@remotion/player';
import {useLayoutEffect,useRef} from 'react';
import {AdmetosOrb,sequence} from './composition';

function launch(host:HTMLElement){

  const finish=()=>document.dispatchEvent(new Event('admetos:finish'));

  const root=createRoot(host);
  function Intro(){
    const ref=useRef<PlayerRef>(null);
    useLayoutEffect(()=>{
      const player=ref.current;
      if(!player)return;
      // On a busy device the end notification can precede React's last paint.
      // Keep the final lockup for a painted frame before fading the page.
      let frame=0;
      const settle=()=>{
        player.removeEventListener("ended",settle);
        player.seekTo(sequence.durationInFrames-1);
        frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(finish)});
      };
      player.addEventListener('ended',settle);
      player.addEventListener('error',finish);
      document.dispatchEvent(new Event('admetos:playing'));
      return ()=>{cancelAnimationFrame(frame);player.removeEventListener('ended',settle);player.removeEventListener('error',finish)};
    },[]);
    return <Player ref={ref} component={AdmetosOrb} compositionWidth={sequence.width}
      compositionHeight={sequence.height} durationInFrames={sequence.durationInFrames} fps={sequence.fps}
      autoPlay controls={false} loop={false} initiallyMuted clickToPlay={false} doubleClickToFullscreen={false}
      allowFullscreen={false} spaceKeyToPlayOrPause={false} moveToBeginningWhenEnded={false}
      numberOfSharedAudioTags={0} style={{width:'100%',height:'100%'}} />;
  }
  root.render(<Intro/>);
}
const host=document.getElementById('ad-orb');
if(host&&!host.hasAttribute('data-static')&&document.body.matches('.ad-login.intro'))launch(host);
