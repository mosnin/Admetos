// @therusln · OpenShaders · https://openshaders.com/@therusln
import vertex from './vertex.glsl';
import field from './field.glsl';
import pixel from './pixel.glsl';

// Keep the supplied sources intact. The only palette substitutions are the
// cyan to violet OKLCH hue range of admetos-mark-96.png and the page black.
const brandedField = field
  .replace('const float HUE = 0.456611961;', 'const float HUE = 191.0 / 360.0;')
  .replace('const float HUE_SPREAD = 0.443587691;', 'const float HUE_SPREAD = 120.0 / 360.0;');

export function mount(canvas) {
  const still = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  if (still.matches || navigator.connection?.saveData ||
      !window.IntersectionObserver || !window.ResizeObserver) return;
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false,
  });
  if (!gl) return;
  const programs = [];
  const scene = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let visible = false, frame = 0, previous = null, elapsed = 0, disposed = false;
  let width = 0, height = 0;
  const size = new ResizeObserver(resize);
  const view = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    refresh();
  });

  function compile(fragment) {
    const program = gl.createProgram();
    if (!program) throw Error('No WebGL program');
    programs.push(program);
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex],[gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      if (!shader) throw Error('No WebGL shader');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const loc = key => gl.getUniformLocation(program, key);
    gl.uniform1f(loc('uLightMode'), 0);
    gl.uniform3f(loc('uDarkBackground'), 10/255, 10/255, 10/255);
    gl.uniform3f(loc('uLightBackground'), 1, 1, 1);
    gl.uniform1f(loc('uPixelRatio'), 1);
    gl.uniform1i(loc('tScene'), 0);
    const resolution = loc('iResolution'), time = loc('iTime');
    return (target, w, h) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.viewport(0, 0, w, h);
      gl.useProgram(program);
      gl.uniform2f(resolution, w, h);
      gl.uniform1f(time, elapsed);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }

  let drawField, drawPixel;
  const limit = Math.min(...gl.getParameter(gl.MAX_VIEWPORT_DIMS),gl.getParameter(gl.MAX_TEXTURE_SIZE));
  function resize() {
    if (disposed) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) { width = height = 0; refresh(); return; }
    const scale = Math.min(1, Math.sqrt(2400000/(w*h)), (limit-6)/Math.max(w,h));
    // At 1x the supplied pixel pass uses six-pixel cells. Its four taps
    // at 1/4 and 3/4 coincide with a 2x2 field texture per display cell.
    // Evaluate all 70 layers at those four positions instead of all 36.
    width = Math.max(1, Math.round(w*scale/6))*6;
    height = Math.max(1, Math.round(h*scale/6))*6;
    canvas.width = width;
    canvas.height = height;
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width/3, height/3, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scene, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { destroy(); return; }
    refresh();
  }

  function canDraw() {
    return !disposed && visible && width && height && !document.hidden && !still.matches;
  }
  function refresh() {
    cancelAnimationFrame(frame);
    if (!canDraw()) previous = null;
    if (canDraw()) frame = requestAnimationFrame(tick);
  }
  function tick(now) {
    if (!canDraw()) return;
    {
      if (previous !== null) elapsed += (now-previous)/1000;
      previous = now;
      gl.bindTexture(gl.TEXTURE_2D, null);
      drawField(framebuffer, width/3, height/3);
      gl.bindTexture(gl.TEXTURE_2D, scene);
      drawPixel(null, width, height);
      if (!canvas.hasAttribute('data-ready')) {
        if (gl.getError() !== gl.NO_ERROR) { destroy(); return; }
        canvas.setAttribute('data-ready', '');
      }
    }
    frame = requestAnimationFrame(tick);
  }
  function leave(e) {
    if (!e.persisted) destroy();
    else cancelAnimationFrame(frame);
  }
  function destroy() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    canvas.removeAttribute('data-ready');
    canvas.removeEventListener('webglcontextlost', destroy);
    size.disconnect();
    view.disconnect();
    still.removeEventListener('change', refresh);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('pageshow', refresh);
    programs.forEach(p => gl.deleteProgram(p));
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(scene);
  }
  try {
    if (!scene || !framebuffer) { destroy(); return; }
    drawField = compile(brandedField);
    drawPixel = compile(pixel);
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    canvas.addEventListener('webglcontextlost', destroy);
    still.addEventListener('change', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', refresh);
    size.observe(canvas);
    view.observe(canvas);
  } catch { destroy(); }
  return destroy;
}

const canvas = document.getElementById('ad-prism');
if (canvas) mount(canvas);
