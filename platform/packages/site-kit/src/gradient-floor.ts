// Shared SVG geometry for the Accounts form and the first frame of the Web reveal.
type Point = readonly [number, number];
type Shape = { k:number; v1:Point; c:Point; l:Point; bottom:number; r:Point; v4:Point; v3:Point; m2:Point; m1:Point; v2:Point };
const color:Shape = {
  k:1, v1:[926.8,565.8], c:[302.1,297.3], l:[291.3,291.3], bottom:1222.8, r:[3155.8,361.3],
  v4:[2493.8,565.8], v3:[2189.3,565.8], m2:[1898.8,428.8], m1:[1510.8,428.8], v2:[1230.8,565.8],
};
const light:Shape = {
  k:.8427, v1:[781.039,476.815], c:[254.588,250.543], l:[245.486,245.486], bottom:1030.49, r:[2659.48,304.477],
  v4:[2101.59,476.815], v3:[1844.98,476.815], m2:[1600.17,361.361], m1:[1273.19,361.361], v2:[1037.23,476.815],
};

export function floorPath(layer:"color"|"light", t:number) {
  const p = layer === "color" ? color : light;
  const l = 110*Math.sin(t), m = -110*Math.sin(t+.5), r = 110*Math.sin(t+1);
  const left = 80*Math.sin(t+Math.PI/2+.25), right = 80*Math.sin(t-Math.PI/2+.75);
  const y = (v:Point, dy:number) => (v[1]+dy*p.k).toFixed(1);
  return `M${p.v1[0]} ${y(p.v1,left)}C${p.v1[0]} ${y(p.v1,left)} ${p.c[0]} ${y(p.c,l)} ${p.l[0]} ${y(p.l,l)}` +
    `V${p.bottom}H${p.r[0]}V${y(p.r,r)}L${p.v4[0]} ${y(p.v4,right)}H${p.v3[0]}V${y(p.v3,right)}` +
    `L${p.m2[0]} ${y(p.m2,m)}H${p.m1[0]}V${y(p.m1,m)}L${p.v2[0]} ${y(p.v2,left)}H${p.v1[0]}V${y(p.v1,left)}Z`;
}

// Only constants and computed path coordinates belong in this markup.
export function floorArt(phase = 0) {
  return `<div class="ui-gf-frame">
    <div class="ui-gf-color"><div class="ui-gf-bleed">
      <svg viewBox="0 0 3447.1 1514.1" preserveAspectRatio="none" focusable="false">
        <defs><linearGradient id="ad-floor-fill" x1="1723.8" y1="423.3" x2="1723.8" y2="894.3" gradientUnits="userSpaceOnUse">
          <stop stop-color="#ffb8a1"/><stop offset=".302885" stop-color="#ac91ff"/><stop offset=".673077" stop-color="#2563eb"/>
        </linearGradient></defs>
        <path fill="url(#ad-floor-fill)" d="${floorPath("color",phase)}"/>
      </svg>
    </div></div>
    <div class="ui-gf-light"><div class="ui-gf-bleed">
      <svg viewBox="0 0 2904.96 1275.97" preserveAspectRatio="none" focusable="false">
        <path fill="#fff" fill-opacity=".8" d="${floorPath("light",phase)}"/>
      </svg>
    </div></div>
  </div>`;
}
