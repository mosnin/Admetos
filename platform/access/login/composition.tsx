import {Composition} from 'remotion';
import {LogoOrb} from './components/snap-cn/logo-orb';
import {logoOrbDuration} from './components/snap-cn/logo-orb/data';

const timing = {
  delay:0, popFrames:8, slideAt:9, slideFrames:22, spinFrames:23, wordDelay:3, holdFrames:4,
};
export const sequence={
  width:320, height:180, fps:30,
  durationInFrames:logoOrbDuration({...timing,words:1}),
};
export const AdmetosOrb=()=>(
  <LogoOrb {...timing} mode="dark" name="Admetos" mark="orb" markSrc="/admetos-mark-96.png"
    background="transparent" markColor="transparent" color="#fafafa" highlight={false}
    fontFamily="InterDisplay, sans-serif" fontWeight={400}
    markSize={96} popScale={1.12} reveal="fade" />
);
export const AdmetosComposition=()=>(
  <Composition id="AdmetosLogoOrb" component={AdmetosOrb} {...sequence} />
);
