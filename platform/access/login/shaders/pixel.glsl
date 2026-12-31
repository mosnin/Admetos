#version 300 es
precision highp float;

uniform sampler2D tScene;
uniform vec2 iResolution;
uniform float iTime;
uniform float uLightMode;
uniform vec3 uDarkBackground;
uniform vec3 uLightBackground;
uniform float uPixelRatio;
out vec4 fragColor;

const float uStrength = 1.27466345;
const float uScale = 1.08271909;
const float uSeed = 0.193833798;

const float TAU = 6.28318530718;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 toInk(vec3 c) { return mix(c - uDarkBackground, uLightBackground - c, uLightMode); }
vec3 fromInk(vec3 ink) { return mix(uDarkBackground + ink, uLightBackground - ink, uLightMode); }
vec3 sceneInk(vec2 uv) { return toInk(texture(tScene, clamp(uv, 0.0, 1.0)).rgb); }

vec3 pixelate(vec2 frag) {
  float cell = max(3.0, floor(uScale * 6.0 * uPixelRatio + 0.5));
  vec2 grid = floor(frag / cell);
  vec2 centre = (grid + 0.5) * cell;
  vec3 ink = vec3(0.0);
  ink += sceneInk((centre + cell * vec2(-0.25, -0.25)) / iResolution);
  ink += sceneInk((centre + cell * vec2(0.25, -0.25)) / iResolution);
  ink += sceneInk((centre + cell * vec2(-0.25, 0.25)) / iResolution);
  ink += sceneInk((centre + cell * vec2(0.25, 0.25)) / iResolution);
  return ink * 0.25;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec3 ink = pixelate(frag);
  vec3 color = fromInk(clamp(ink, 0.0, 1.0));
  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
