import { useEffect, useRef, type RefObject } from 'react';
import { HIDDEN_ANIMATION_ATTR } from '@/lib/hiddenAnimationGate';

// Sample only the near-side lane. Coordinates here use a 790 × 494 reference
// grid; the texture itself retains the full resolution of the original artwork.
const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D artwork;
uniform float seconds;

float lane(float x) {
  float d = x - 575.0;
  return 253.0 - .213*d - .00043*pow(max(d,0.0),2.0) - 3.0*smoothstep(0.0,100.0,-d);
}

void main() {
  vec2 p = (vec2(.38,.30) + uv*vec2(.62,.37)) * vec2(790,494);
  float h = p.y - lane(p.x);
  float band = (1.0 - smoothstep(4.0,23.0,abs(h))) * smoothstep(309.0,412.0,p.x);
  if (band <= 0.0) { color = vec4(0); return; }

  // Travelling ripples bend the existing fibres along the curved disc. Each
  // streamline advances at its own speed. No layers trade opacity or reset.
  float inner = exp(-.009*h*h);
  float fast = p.x - 22.0*seconds;
  float slow = p.x - 12.0*seconds;
  float a = fast*.064 + h*.18 + .8*sin(fast*.023);
  float b = slow*.091 - h*.21 + 1.7*sin(slow*.022);
  float edge = 1.0 - smoothstep(774.0,790.0,p.x);
  float x = p.x + mix(4.3*sin(b), 5.8*sin(a), inner) * band * edge;
  float y = lane(x) + h + band*mix(.95*sin(b), 1.25*sin(a+.9), inner);
  color = vec4(texture(artwork,vec2(x,y)/vec2(790,494)).rgb,band);
}`;

export function AccretionFlow({ source }: { source: RefObject<HTMLImageElement | null> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const image = source.current;
    if (!canvas || !image || typeof WebGL2RenderingContext === 'undefined') return;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, premultipliedAlpha: false, powerPreference: 'low-power' });
    if (!gl) return;
    const program = gl.createProgram();
    if (!program) return;
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) { gl.deleteProgram(program); return; }
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return; }
    gl.useProgram(program);
    const time = gl.getUniformLocation(program, 'seconds');
    const texture = gl.createTexture();
    if (!texture) { gl.deleteProgram(program); return; }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    let ready = false;
    let elapsed = 0;
    let previous = 0;
    let frame = 0;
    const draw = (now: number) => {
      if (!previous || now - previous >= 1000 / 30 - 1) {
        elapsed += previous ? Math.min(100, now - previous) / 1000 : 0;
        previous = now;
        gl.uniform1f(time, elapsed);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      frame = requestAnimationFrame(draw);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      previous = 0;
      if (ready && !gl.isContextLost() && !document.hidden && !document.documentElement.hasAttribute(HIDDEN_ANIMATION_ATTR)) {
        frame = requestAnimationFrame(draw);
      }
    };
    const upload = () => {
      if (!image.naturalWidth) return;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
      ready = true;
      sync();
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: [HIDDEN_ANIMATION_ATTR] });
    document.addEventListener('visibilitychange', sync);
    canvas.addEventListener('webglcontextlost', sync);
    image.addEventListener('load', upload);
    if (image.complete) upload();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      canvas.removeEventListener('webglcontextlost', sync);
      image.removeEventListener('load', upload);
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
    };
  }, [source]);

  return <canvas ref={ref} aria-hidden className="cosmic-accretion" width={984} height={367} />;
}
