import * as THREE from 'three';

export const GLSL_NOISE = /* glsl */ `
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash31(vec3 p3){ p3 = fract(p3 * .1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(hash31(i+vec3(0,0,0)), hash31(i+vec3(1,0,0)), f.x),
                 mix(hash31(i+vec3(0,1,0)), hash31(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(hash31(i+vec3(0,0,1)), hash31(i+vec3(1,0,1)), f.x),
                 mix(hash31(i+vec3(0,1,1)), hash31(i+vec3(1,1,1)), f.x), f.y), f.z);
}
float vnoise2(vec2 x){
  vec2 i = floor(x); vec2 f = fract(x); f = f*f*(3.0-2.0*f);
  return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+vec2(1,1)), f.x), f.y);
}
float fbm3(vec3 p, int oct){
  float a = .5, s = 0.;
  for (int i = 0; i < 8; i++){ if (i >= oct) break; s += a * vnoise(p); p = p * 2.03 + 11.7; a *= .5; }
  return s;
}
float fbm2(vec2 p, int oct){
  float a = .5, s = 0.;
  for (int i = 0; i < 8; i++){ if (i >= oct) break; s += a * vnoise2(p); p = p * 2.03 + 7.3; a *= .5; }
  return s;
}
`;

/** Directional "sun" shared by every lit mesh and custom shader (world space, towards the sun). */
export const SUN_DIR = new THREE.Vector3(-0.55, 0.5, 0.67).normalize();

export const c = (hex: string | number): THREE.Color => new THREE.Color(hex);

let glowTex: THREE.CanvasTexture | null = null;
/** Soft radial gradient used by sprites (lamps, flares). Procedural, no image download. */
export function glowTexture(): THREE.CanvasTexture {
  if (glowTex) return glowTex;
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  gr.addColorStop(0.6, 'rgba(255,255,255,0.1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

export function glowSprite(color: THREE.ColorRepresentation, size: number, opacity = 1): THREE.Sprite {
  const m = new THREE.SpriteMaterial({
    map: glowTexture(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity,
  });
  const s = new THREE.Sprite(m); s.scale.set(size, size, 1); return s;
}

/** Dispose geometry + materials of everything under a root. */
export function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = (m as { material?: THREE.Material | THREE.Material[] }).material;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
  });
}

export interface FrameCtx {
  time: number;          // cosmetic shader clock (s)
  dt: number;
  camera: THREE.PerspectiveCamera;
  viewHeight: number;    // world units visible vertically at z=0
  pxScale: number;       // pixels per world unit per unit of 1/depth (for billboard sizing)
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Deterministic small hash -> [0,1) for per-index cosmetic variation. */
export function rand1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}
