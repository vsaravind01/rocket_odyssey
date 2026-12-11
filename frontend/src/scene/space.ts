// Sky/nebula backdrop (screen-space shader) and parallax star layers.
import * as THREE from 'three';
import { GLSL_NOISE, rand1 } from './common';
import type { SkyState } from './sky';

export class Backdrop {
  readonly mesh: THREE.Mesh;
  private u = {
    uTime: { value: 0 }, uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
    uAtmos: { value: 1 }, uSpace: { value: 0 }, uCam: { value: new THREE.Vector2() }, uRoll: { value: 0 },
    uAspect: { value: 1 }, uView: { value: 100 }, uSunScreen: { value: new THREE.Vector2(0.22, 0.7) },
  };

  constructor() {
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u, depthTest: false, depthWrite: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        ${GLSL_NOISE}
        uniform float uTime, uAtmos, uSpace, uRoll, uAspect, uView; uniform vec3 uTop, uHorizon; uniform vec2 uCam, uSunScreen;
        varying vec2 vUv;
        void main(){
          vec2 sp = (vUv - 0.5) * vec2(uAspect, 1.0);
          float cr = cos(uRoll), sr = sin(uRoll);
          vec2 w = vec2(cr * sp.x - sr * sp.y, sr * sp.x + cr * sp.y); // world-aligned screen offset
          // daytime / transition gradient
          float h = pow(clamp(vUv.y, 0.0, 1.0), 0.75);
          vec3 sky = mix(uHorizon, uTop, h);
          vec2 sd = (vUv - uSunScreen) * vec2(uAspect, 1.0);
          float sun = exp(-dot(sd, sd) * 6.0) * 0.16 + exp(-dot(sd, sd) * 80.0) * 0.35;
          sky += vec3(1.0, 0.85, 0.6) * sun * uAtmos;
          // nebula (deep space): slow parallax with camera position
          vec2 q = w * uView * 0.0016 + uCam * 0.00007;
          float n1 = fbm2(q * 1.3 + 3.1, 6);
          float n2 = fbm2(q * 2.7 - 9.4 + n1 * 1.6, 5);
          float n3 = fbm2(q * 0.6 + 21.0, 4);
          vec3 neb = vec3(0.0);
          neb += vec3(0.30, 0.05, 0.42) * smoothstep(0.42, 0.85, n1) * 0.55;
          neb += vec3(0.02, 0.22, 0.38) * smoothstep(0.45, 0.9, n2) * 0.55;
          neb += vec3(0.45, 0.12, 0.10) * smoothstep(0.55, 0.95, n3 * n1 * 1.7) * 0.35;
          vec3 deep = vec3(0.004, 0.006, 0.014) + neb * 0.5;
          vec3 col = mix(sky, deep, uSpace);
          // blend remaining violet hues so the transition has nebula tint, not a hard cut
          col += neb * 0.25 * (1.0 - uSpace) * (1.0 - uAtmos);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const geo = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -1000;
  }

  update(time: number, sky: SkyState, camX: number, camY: number, roll: number, aspect: number, viewH: number): void {
    const u = this.u;
    u.uTime.value = time;
    u.uTop.value.setRGB(sky.top[0], sky.top[1], sky.top[2], THREE.SRGBColorSpace);
    u.uHorizon.value.setRGB(sky.horizon[0], sky.horizon[1], sky.horizon[2], THREE.SRGBColorSpace);
    u.uAtmos.value = sky.atmos; u.uSpace.value = sky.space;
    u.uCam.value.set(camX, camY); u.uRoll.value = roll; u.uAspect.value = aspect; u.uView.value = viewH;
  }
}

interface StarLayer { pts: THREE.Points; parallax: number }

export class Starfield {
  readonly group = new THREE.Group();
  private layers: StarLayer[] = [];
  private uTime = { value: 0 }; private uSpace = { value: 1 }; private uPx = { value: 1 };
  private static readonly H = 7500;

  constructor() {
    const defs = [
      { n: 2600, parallax: 0.02, size: [1.0, 1.8], bright: 0.55 },
      { n: 1200, parallax: 0.06, size: [1.4, 2.6], bright: 0.8 },
      { n: 420, parallax: 0.15, size: [2.0, 3.6], bright: 1.2 },
    ];
    let seed = 1;
    for (const d of defs) {
      const pos = new Float32Array(d.n * 3); const col = new Float32Array(d.n * 3);
      const sz = new Float32Array(d.n); const ph = new Float32Array(d.n);
      const tints = [[0.75, 0.85, 1.0], [1.0, 0.95, 0.85], [1.0, 0.75, 0.6], [0.85, 0.8, 1.0]];
      for (let i = 0; i < d.n; i++) {
        pos[i * 3] = (rand1(seed++) * 2 - 1) * Starfield.H; pos[i * 3 + 1] = (rand1(seed++) * 2 - 1) * Starfield.H;
        pos[i * 3 + 2] = 0;
        const t = tints[Math.floor(rand1(seed++) * tints.length)]; const b = d.bright * (0.5 + rand1(seed++) * 0.7);
        col[i * 3] = t[0] * b; col[i * 3 + 1] = t[1] * b; col[i * 3 + 2] = t[2] * b;
        sz[i] = d.size[0] + rand1(seed++) * (d.size[1] - d.size[0]); ph[i] = rand1(seed++) * 6.283;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
      g.setAttribute('aPh', new THREE.BufferAttribute(ph, 1));
      const uCam = { value: new THREE.Vector2() };
      const m = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uTime: this.uTime, uSpace: this.uSpace, uPx: this.uPx, uCam, uPar: { value: d.parallax }, uH: { value: Starfield.H } },
        vertexShader: /* glsl */ `
          attribute vec3 aCol; attribute float aSize; attribute float aPh;
          uniform float uTime, uPar, uH, uPx; uniform vec2 uCam;
          varying vec3 vCol;
          void main(){
            vec2 p = mod(position.xy - uCam * uPar + uH, 2.0 * uH) - uH;
            vec4 mv = viewMatrix * vec4(uCam + p, -4000.0, 1.0);
            gl_Position = projectionMatrix * mv;
            float tw = 0.75 + 0.25 * sin(uTime * (0.8 + aPh * 0.3) + aPh * 9.0);
            gl_PointSize = aSize * uPx * (0.85 + 0.3 * tw);
            vCol = aCol * tw;
          }`,
        fragmentShader: /* glsl */ `
          uniform float uSpace; varying vec3 vCol;
          void main(){
            vec2 p = gl_PointCoord * 2.0 - 1.0; float d = length(p);
            float a = smoothstep(1.0, 0.0, d); a *= a;
            gl_FragColor = vec4(vCol * a * uSpace, 1.0);
          }`,
      });
      const pts = new THREE.Points(g, m);
      pts.frustumCulled = false; pts.renderOrder = -900;
      this.group.add(pts);
      this.layers.push({ pts, parallax: d.parallax });
    }
  }

  /** `parallax` entries are the fraction of world screen-motion each layer shows (depth-corrected here). */
  update(time: number, space: number, camX: number, camY: number, camZ: number, dpr: number): void {
    this.uTime.value = time; this.uSpace.value = space; this.uPx.value = dpr;
    for (const l of this.layers) {
      const u = (l.pts.material as THREE.ShaderMaterial).uniforms;
      (u.uCam.value as THREE.Vector2).set(camX, camY);
      u.uPar.value = l.parallax * (4000 + camZ) / Math.max(camZ, 1);
    }
    this.group.visible = space > 0.01;
  }
}
