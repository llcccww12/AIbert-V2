import { useEffect, useRef } from 'react';

interface CosmicUniverseCanvasProps {
  /** Render a single serene static frame instead of animating (prefers-reduced-motion). */
  reducedMotion?: boolean;
  /** Subtle extra energy during active loading vs calm orbital cruise at login. */
  loading?: boolean;
  className?: string;
}

const VERTEX_SHADER_SOURCE = `
attribute vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

// Real-time relativistic Schwarzschild gravitational-lensing black hole +
// multi-layer parallax starfield + distant spiral companion galaxies.
// Rendered edge-to-edge in HDR linear space with ACES filmic tone mapping and
// triangular dithering so dark cosmic gradients have zero banding or color blocks.
const FRAGMENT_SHADER_SOURCE = `
precision highp float;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uPointer;
uniform float uWarmup;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2D(p);
    p = rot * p * 2.04 + vec2(13.7, 7.3);
    a *= 0.5;
  }
  return v;
}

// Crisp pinpoint star layer with realistic blackbody star tints and subtle twinkle
vec3 starLayer(vec2 skyUv, float scale, float density, float time, float seed) {
  vec2 gv = fract(skyUv * scale) - 0.5;
  vec2 id = floor(skyUv * scale);
  vec2 rnd = hash22(id + seed);
  if (rnd.x < density) return vec3(0.0);

  vec2 offset = (hash22(id + seed + 17.3) - 0.5) * 0.72;
  float d = length(gv - offset);

  float size = mix(0.011, 0.042, pow(max(rnd.y, 1e-4), 3.6));
  float core = smoothstep(size, 0.0, d);
  float halo = exp(-d * d / (size * size * 7.0)) * 0.34;

  float twinkle = 0.76 + 0.24 * sin(time * (1.1 + rnd.x * 2.5) + rnd.y * TAU);
  float brightness = pow(max(rnd.y, 1e-4), 2.7) * twinkle;

  vec3 tint = mix(
    vec3(0.72, 0.84, 1.0),
    vec3(1.0, 0.87, 0.68),
    hash12(id + seed + 41.9)
  );
  return tint * (core + halo) * brightness;
}

// Distant miniature spiral galaxy in the deep cosmic periphery (foreshadowing companion galaxies)
vec3 distantGalaxy(
  vec2 p,
  vec2 center,
  float size,
  float tilt,
  float angle,
  vec3 coreCol,
  vec3 armCol,
  float time
) {
  vec2 q = (p - center) / size;
  float ca = cos(angle);
  float sa = sin(angle);
  q = mat2(ca, -sa, sa, ca) * q;
  q.y /= tilt;

  float r = length(q);
  if (r > 2.3) return vec3(0.0);

  float theta = atan(q.y, q.x);
  float spiral = sin(theta * 2.0 - log(r + 0.09) * 5.0 - time * 0.14);
  float arms = smoothstep(-0.18, 0.96, spiral) * exp(-r * 2.1) * smoothstep(0.05, 0.26, r);
  float dust = fbm(q * 3.6 + vec2(theta * 0.35, 0.0));
  arms *= 0.55 + 0.65 * dust;

  float core = exp(-r * r * 17.0) * 0.82 + exp(-r * 4.0) * 0.24;
  return coreCol * core + armCol * arms * 0.44;
}

// Continuous deep-space skybox evaluated from outgoing ray direction
vec3 sampleCosmos(vec3 dir, float time) {
  vec3 d = normalize(dir);
  vec2 skyUv = vec2(atan(d.x, d.z) / PI, asin(clamp(d.y, -1.0, 1.0)) / (PI * 0.5));

  // Deep midnight-indigo cosmic void (uniform, refined, never muddy brown)
  vec3 col = vec3(0.005, 0.007, 0.013);

  // Subtle diagonal Milky Way dust ribbon spanning the entire window seamlessly
  vec2 bandCoord = vec2(skyUv.x * 4.2 + skyUv.y * 1.9, skyUv.y * 4.8 - skyUv.x * 1.5);
  float bandMask = exp(-bandCoord.y * bandCoord.y * 1.15);
  float neb1 = fbm(bandCoord * 1.6 + vec2(time * 0.007, 0.0));
  float neb2 = fbm(bandCoord * 3.4 - vec2(time * 0.011, neb1 * 0.7));
  float neb = smoothstep(0.30, 0.86, neb1 * 0.62 + neb2 * 0.38) * bandMask;
  col += mix(vec3(0.016, 0.028, 0.058), vec3(0.052, 0.044, 0.038), neb2) * neb * 0.55;

  // Multi-depth starfield with slow celestial drift
  float drift = time * 0.0028;
  col += starLayer(skyUv + vec2(drift * 0.45, drift * 0.14), 52.0, 0.78, time, 1.1) * 1.2;
  col += starLayer(skyUv + vec2(drift * 0.95, -drift * 0.18), 96.0, 0.82, time, 7.7) * 0.88;
  col += starLayer(skyUv + vec2(-drift * 0.60, drift * 0.26), 168.0, 0.86, time, 23.4) * 0.56;

  // Delicate distant companion spiral galaxies framing the deep periphery
  col += distantGalaxy(
    skyUv,
    vec2(-0.135, 0.132),
    0.036,
    0.42,
    0.55,
    vec3(0.96, 0.85, 0.68),
    vec3(0.45, 0.60, 0.92),
    time
  ) * 0.42;
  col += distantGalaxy(
    skyUv,
    vec2(0.142, 0.092),
    0.028,
    0.36,
    -0.64,
    vec3(0.86, 0.91, 1.0),
    vec3(0.54, 0.66, 0.96),
    time
  ) * 0.36;
  col += distantGalaxy(
    skyUv,
    vec2(-0.146, -0.095),
    0.022,
    0.48,
    1.12,
    vec3(0.98, 0.82, 0.62),
    vec3(0.66, 0.52, 0.46),
    time
  ) * 0.30;

  return col;
}

// Volumetric relativistic plasma disk sample; returns vec4(rgb emission, optical density)
vec4 sampleAccretionDisk(vec3 hitPos, vec3 rayDir, float time) {
  float r = length(hitPos.xz);
  float innerR = 1.48;
  float outerR = 5.65;
  if (r < innerR || r > outerR) return vec4(0.0);

  float radialT = (r - innerR) / (outerR - innerR);
  float innerFade = smoothstep(innerR, innerR + 0.26, r);
  float outerFade = pow(max(1.0 - radialT, 1e-4), 2.2);

  // Differential Keplerian orbital swirl (inner plasma spins faster than outer rim)
  float angle = atan(hitPos.z, hitPos.x);
  float omega = 1.45 / pow(r, 1.15);
  float swirlAngle = angle - time * omega + 3.6 / pow(r, 0.65);

  // Seamless angular noise sampling (no seam at +-PI)
  vec2 ring1 = vec2(cos(swirlAngle), sin(swirlAngle)) * (1.25 + r * 0.46);
  vec2 ring2 = vec2(cos(swirlAngle * 2.0 - time * 0.28), sin(swirlAngle * 2.0 - time * 0.28)) * (2.1 + r * 0.68);
  float filaments = fbm(ring1 + vec2(r * 1.5, -time * 0.22));
  float fineStreaks = noise2D(ring2 + vec2(r * 4.8, filaments * 2.1));

  // Crisp luminous concentric plasma rings + organic turbulent flow
  float bands = 0.54 + 0.46 * sin(r * 9.8 - filaments * 4.4 - time * 1.05);
  float density = innerFade * outerFade * (0.40 + 0.88 * filaments * bands) * (0.64 + 0.56 * fineStreaks);

  // Incandescent inner edge surge right outside the innermost stable circular orbit
  float iscoGlow = exp(-abs(r - 1.72) * 6.0) * 1.45;
  density += iscoGlow * outerFade;

  // Relativistic Doppler beaming: approaching plasma glows brighter & whiter
  vec3 tangentVel = normalize(vec3(-hitPos.z, 0.0, hitPos.x));
  float doppler = dot(tangentVel, normalize(rayDir));
  float beaming = clamp(1.0 + doppler * 0.48, 0.56, 1.60);

  // Starlight ivory -> champagne gold -> deep amber -> whisper cool slate outer edge
  vec3 hotCol = vec3(1.00, 0.97, 0.91);
  vec3 midCol = vec3(0.98, 0.72, 0.40);
  vec3 warmOuter = vec3(0.60, 0.33, 0.19);
  vec3 coolRim = vec3(0.28, 0.40, 0.66);

  vec3 col = mix(hotCol, midCol, smoothstep(0.0, 0.34, radialT));
  col = mix(col, warmOuter, smoothstep(0.30, 0.76, radialT));
  col = mix(col, coolRim, smoothstep(0.64, 1.0, radialT) * 0.48);
  col = mix(col, hotCol, clamp(doppler * 0.30, 0.0, 0.34));

  return vec4(col * density * beaming * 1.55, density);
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 fragCoord = gl_FragCoord.xy;
  vec2 uv = (fragCoord - 0.5 * uResolution) / min(uResolution.x, uResolution.y);

  // Position the black hole gracefully above center so AIbert + login CTA breathe beneath it
  vec2 bhUv = uv - vec2(0.0, 0.115);

  // Smooth opening glide-in (1.0 -> 0.0 over first ~2.2s)
  float intro = exp(-uTime * 1.05);
  float energy = 1.0 + uWarmup * 0.38 + intro * 0.72;
  float simTime = uTime * 0.85;

  // Cinematic 50mm camera orbiting softly with spring-damped pointer parallax
  float breath = sin(uTime * 0.58);
  vec3 camPos = vec3(
    uPointer.x * 1.15 + sin(uTime * 0.19) * 0.32,
    2.45 + uPointer.y * 0.70 + breath * 0.12,
    -22.0 - intro * 5.2 + breath * 0.45
  );
  vec3 target = vec3(0.0, -0.05, 0.0);
  vec3 forward = normalize(target - camPos);

  // Subtle Interstellar-inspired Dutch roll (~7.5 deg)
  float roll = -0.13 + uPointer.x * 0.025;
  vec3 worldUp = vec3(sin(roll), cos(roll), 0.0);
  vec3 right = normalize(cross(forward, worldUp));
  vec3 up = cross(right, forward);

  float focalLength = 1.25;
  vec3 rayDir = normalize(forward * focalLength + right * bhUv.x + up * bhUv.y);

  // Analytically jump straight to the r = 14.0 gravitational sphere entry (0 seam: gravity tapers smoothly to 0 at r = 14)
  float gravRadius = 14.0;
  float bProj = dot(camPos, rayDir);
  float cSph = dot(camPos, camPos) - gravRadius * gravRadius;
  float disc = bProj * bProj - cSph;

  vec3 pos = camPos;
  vec3 dir = rayDir;
  vec3 accum = vec3(0.0);
  float transmittance = 1.0;
  float minR = 100.0;
  bool captured = false;

  if (disc > 0.0) {
    float tEnter = max(0.0, -bProj - sqrt(disc));
    pos = camPos + dir * tEnter;

    // Relativistic null-geodesic raymarching inside the r <= 14 sphere
    for (int i = 0; i < 72; i++) {
      float r2 = dot(pos, pos);
      float r = sqrt(r2);
      minR = min(minR, r);

      if (r < 1.0) {
        captured = true;
        break;
      }
      if (r > gravRadius + 0.15 && dot(pos, dir) > 0.0) {
        break;
      }

      float stepSize = clamp(r * 0.082, 0.036, 0.52);
      vec3 prevPos = pos;

      // Exact Schwarzschild null-geodesic bending, tapered cleanly to 0 at gravRadius
      vec3 crossL = cross(pos, dir);
      float h2 = dot(crossL, crossL);
      float gravFade = smoothstep(gravRadius, gravRadius - 3.0, r);
      vec3 accel = -1.5 * h2 * pos / (r2 * r2 * r) * gravFade;

      dir = normalize(dir + accel * stepSize);
      pos += dir * stepSize;

      // Exact equatorial accretion plane intersection (y = 0)
      if (prevPos.y * pos.y <= 0.0) {
        float denom = abs(prevPos.y) + abs(pos.y) + 1e-5;
        float tHit = abs(prevPos.y) / denom;
        vec3 hitPos = mix(prevPos, pos, tHit);
        vec4 disk = sampleAccretionDisk(hitPos, dir, simTime * energy);
        accum += disk.rgb * transmittance;
        transmittance *= exp(-disk.a * 0.65);
      }

      // Soft volumetric photon-sphere corona glow
      float corona = exp(-abs(r - 1.52) * 7.5) * stepSize * 0.052;
      accum += vec3(1.0, 0.85, 0.64) * corona * transmittance;
    }
  }

  vec3 color = vec3(0.0);
  if (!captured) {
    color = sampleCosmos(dir, simTime) * transmittance;
  }

  // Razor-sharp Einstein photon ring breathing along the silhouette edge
  if (minR < 4.5) {
    float ringGlow = exp(-abs(minR - 1.48) * 14.5) * (captured ? 0.52 : 0.92);
    float ringBreath = 0.86 + 0.14 * sin(uTime * 1.25);
    accum += vec3(1.0, 0.91, 0.74) * ringGlow * ringBreath * 0.58;
  }

  color += accum;

  // ACES filmic tone mapping + gamma + subtle cinema fade-in
  color = acesToneMap(max(color, vec3(0.0)));
  color = pow(max(color, vec3(1e-5)), vec3(1.0 / 2.2));
  color *= smoothstep(0.0, 0.5, uTime);

  // Triangular dithering removes 8-bit dark gradient banding completely
  float dither = (hash12(fragCoord + fract(uTime * 19.0)) - 0.5) / 255.0;
  color = clamp(color + dither, 0.0, 1.0);

  gl_FragColor = vec4(color, 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

export function CosmicUniverseCanvas({
  reducedMotion = false,
  loading = true,
  className,
}: CosmicUniverseCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (typeof window !== 'undefined' && /jsdom/i.test(window.navigator?.userAgent ?? '')) return;

    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });
    } catch {
      gl = null;
    }
    if (!gl) return;

    const program = createProgram(gl);
    if (!program) return;

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, 'aPosition');
    const resLoc = gl.getUniformLocation(program, 'uResolution');
    const timeLoc = gl.getUniformLocation(program, 'uTime');
    const pointerLoc = gl.getUniformLocation(program, 'uPointer');
    const warmupLoc = gl.getUniformLocation(program, 'uWarmup');

    gl.useProgram(program);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    let disposed = false;
    let rafId = 0;
    let width = 1;
    let height = 1;
    let elapsedSec = 0;
    let lastFrameMs = performance.now();
    let pointerTargetX = 0;
    let pointerTargetY = 0;
    let pointerX = 0;
    let pointerY = 0;
    let warmup = loadingRef.current ? 1 : 0;

    const resize = () => {
      if (!gl || disposed) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.round((rect.width || window.innerWidth) * dpr));
      height = Math.max(1, Math.round((rect.height || window.innerHeight) * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
    };

    const draw = (timeSec: number) => {
      if (!gl || disposed) return;
      gl.uniform2f(resLoc, width, height);
      gl.uniform1f(timeLoc, timeSec);
      gl.uniform2f(pointerLoc, pointerX, pointerY);
      gl.uniform1f(warmupLoc, warmup);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    const isWindowHidden = () =>
      document.hidden || document.documentElement.getAttribute('data-app-hidden') === 'true';

    const tick = (nowMs: number) => {
      if (disposed) return;
      if (isWindowHidden()) {
        rafId = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      elapsedSec += dt;

      const ease = 1 - Math.exp(-dt * 3.8);
      pointerX += (pointerTargetX - pointerX) * ease;
      pointerY += (pointerTargetY - pointerY) * ease;
      const targetWarmup = loadingRef.current ? 1 : 0;
      warmup += (targetWarmup - warmup) * (1 - Math.exp(-dt * 1.8));

      draw(elapsedSec);
      rafId = window.requestAnimationFrame(tick);
    };

    const syncLoop = () => {
      if (disposed) return;
      resize();
      if (reducedMotion) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        draw(4.2);
        return;
      }
      if (isWindowHidden()) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        return;
      }
      if (!rafId) {
        lastFrameMs = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (reducedMotion) return;
      const nx = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = -((event.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
      pointerTargetX = Math.max(-1, Math.min(1, nx));
      pointerTargetY = Math.max(-1, Math.min(1, ny));
    };

    const onPointerLeave = () => {
      pointerTargetX = 0;
      pointerTargetY = 0;
    };

    const onResize = () => {
      resize();
      if (reducedMotion) draw(4.2);
    };

    const onVisibilityChange = () => syncLoop();

    const observer = new MutationObserver(() => syncLoop());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-app-hidden'],
    });

    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave);
    document.addEventListener('visibilitychange', onVisibilityChange);

    syncLoop();

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (gl) {
        if (buffer) gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
      }
    };
  }, [reducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-testid="cosmic-universe-canvas"
      className={className}
    />
  );
}
