// Cosmetic billboard particle pools (instanced quads). Particles are spawned from backend positions;
// they never feed back into anything and are not part of the simulation.
import * as THREE from 'three';
import { GLSL_NOISE } from './common';

export interface Emit {
  x: number; y: number; z?: number; vx?: number; vy?: number; vz?: number;
  life: number; size0: number; size1: number;
  c0: [number, number, number]; c1?: [number, number, number]; a0?: number; drag?: number; seed?: number;
}

export class ParticlePool {
  readonly mesh: THREE.Mesh;
  private max: number; private n = 0;
  private pos: Float32Array; private vel: Float32Array;
  private age: Float32Array; private life: Float32Array;
  private s0: Float32Array; private s1: Float32Array; private c0: Float32Array; private c1: Float32Array;
  private a0: Float32Array; private drag: Float32Array;
  private iPos: THREE.InstancedBufferAttribute; private iCol: THREE.InstancedBufferAttribute;
  private iSize: THREE.InstancedBufferAttribute; private iSeed: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;
  private cursor = 0;

  constructor(max: number, additive: boolean, softness = 1) {
    this.max = max;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3);
    this.age = new Float32Array(max).fill(1e9); this.life = new Float32Array(max).fill(1);
    this.s0 = new Float32Array(max); this.s1 = new Float32Array(max);
    this.c0 = new Float32Array(max * 3); this.c1 = new Float32Array(max * 3);
    this.a0 = new Float32Array(max); this.drag = new Float32Array(max);
    const g = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    g.index = quad.index; g.setAttribute('position', quad.getAttribute('position')); g.setAttribute('uv', quad.getAttribute('uv'));
    this.iPos = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.iCol = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.iSize = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.iSeed = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
    g.setAttribute('iPos', this.iPos); g.setAttribute('iCol', this.iCol);
    g.setAttribute('iSize', this.iSize); g.setAttribute('iSeed', this.iSeed);
    g.instanceCount = 0;
    this.geo = g;
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uSoft: { value: softness }, uAdd: { value: additive ? 1 : 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec4 iCol; attribute float iSize; attribute float iSeed;
        varying vec4 vCol; varying vec2 vUv; varying float vSeed;
        void main(){
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          float a = iSeed * 6.2831;
          mat2 r = mat2(cos(a), -sin(a), sin(a), cos(a));
          mv.xy += r * position.xy * iSize;
          gl_Position = projectionMatrix * mv;
          vCol = iCol; vUv = uv; vSeed = iSeed;
        }`,
      fragmentShader: /* glsl */ `
        ${GLSL_NOISE}
        uniform float uSoft; uniform float uAdd;
        varying vec4 vCol; varying vec2 vUv; varying float vSeed;
        void main(){
          vec2 p = vUv * 2.0 - 1.0; float d = length(p);
          if (d > 1.0) discard;
          float a = pow(1.0 - d, 1.0 + uSoft);
          if (uAdd < 0.5) { float n = fbm2(p * 2.2 + vSeed * 40.0, 4); a *= smoothstep(0.15, 0.75, n + (1.0 - d) * 0.5); }
          gl_FragColor = vec4(vCol.rgb, vCol.a * a);
        }`,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 20 : 15;
  }

  emit(e: Emit): void {
    const i = this.cursor; this.cursor = (this.cursor + 1) % this.max;
    this.pos[i * 3] = e.x; this.pos[i * 3 + 1] = e.y; this.pos[i * 3 + 2] = e.z ?? 0;
    this.vel[i * 3] = e.vx ?? 0; this.vel[i * 3 + 1] = e.vy ?? 0; this.vel[i * 3 + 2] = e.vz ?? 0;
    this.age[i] = 0; this.life[i] = e.life; this.s0[i] = e.size0; this.s1[i] = e.size1;
    const c1 = e.c1 ?? e.c0;
    this.c0.set(e.c0, i * 3); this.c1.set(c1, i * 3);
    this.a0[i] = e.a0 ?? 1; this.drag[i] = e.drag ?? 0;
    this.iSeed.array[i] = e.seed ?? Math.random();
    this.iSeed.needsUpdate = true;
  }

  update(dt: number): void {
    let maxUsed = 0;
    const ip = this.iPos.array as Float32Array; const ic = this.iCol.array as Float32Array;
    const is = this.iSize.array as Float32Array;
    for (let i = 0; i < this.max; i++) {
      const age = this.age[i];
      if (age >= this.life[i]) { is[i] = 0; ic[i * 4 + 3] = 0; continue; }
      this.age[i] = age + dt;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= k; this.vel[i * 3 + 1] *= k; this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = Math.min(1, this.age[i] / this.life[i]);
      ip[i * 3] = this.pos[i * 3]; ip[i * 3 + 1] = this.pos[i * 3 + 1]; ip[i * 3 + 2] = this.pos[i * 3 + 2];
      is[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      for (let j = 0; j < 3; j++) ic[i * 4 + j] = this.c0[i * 3 + j] + (this.c1[i * 3 + j] - this.c0[i * 3 + j]) * t;
      ic[i * 4 + 3] = this.a0[i] * (1 - t) * (1 - t) * Math.min(1, t * 12 + 0.15);
      maxUsed = i + 1;
    }
    this.n = maxUsed;
    this.geo.instanceCount = this.n;
    this.iPos.needsUpdate = true; this.iCol.needsUpdate = true; this.iSize.needsUpdate = true;
  }

  clear(): void { this.age.fill(1e9); this.n = 0; this.geo.instanceCount = 0; }
  dispose(): void { this.geo.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}
