import * as THREE from 'three';
import type { BlackHoleInit, InitMsg } from '../net/protocol';
import { GLSL_NOISE, disposeTree } from './common';
import { GravityRings } from './rings';

const DISK_FRAG = /* glsl */ `
  ${GLSL_NOISE}
  uniform float uTime, uInner, uOuter; varying vec2 vP;
  void main(){
    float r = length(vP);
    float u = (r - uInner) / (uOuter - uInner);
    if (u < 0.0 || u > 1.0) discard;
    float a = atan(vP.y, vP.x);
    float omega = 2.2 * pow(uInner / max(r, 1.0), 1.5);
    float s = a + log(r) * 1.7 - uTime * omega;
    float streak = fbm2(vec2(s * 2.4, r * 0.09), 5);
    float fine = fbm2(vec2(s * 9.0, r * 0.4), 3);
    float mask = smoothstep(0.0, 0.05, u) * (1.0 - smoothstep(0.3, 1.0, u));
    float dop = 1.0 + 0.7 * cos(a - 0.6);                      // approaching side brighter
    vec3 hot = vec3(1.0, 0.93, 0.82); vec3 mid = vec3(1.0, 0.52, 0.12); vec3 cool = vec3(0.65, 0.12, 0.05);
    vec3 col = mix(hot, mid, smoothstep(0.0, 0.35, u));
    col = mix(col, cool, smoothstep(0.35, 1.0, u));
    float inten = 0.55 * (0.12 + 2.2 * pow(1.0 - u, 4.0)) * dop * (0.35 + 0.9 * streak) * (0.8 + 0.4 * fine);
    gl_FragColor = vec4(col * inten * mask, 1.0);
  }`;

const HALO_FRAG = /* glsl */ `
  ${GLSL_NOISE}
  uniform float uTime, uKill; varying vec2 vP;
  void main(){
    float r = length(vP) / uKill;                              // 1 = horizon
    float a = atan(vP.y, vP.x);
    // photon ring hugging the horizon + lensed image of the far side of the disk arching over/under it
    float ring = exp(-pow((r - 1.08) * 14.0, 2.0)) * 3.0;
    float arc = exp(-pow((r - 1.38) * 5.0, 2.0)) * pow(abs(sin(a)), 3.0) * 2.4;
    float arc2 = exp(-pow((r - 1.9) * 3.2, 2.0)) * pow(abs(sin(a)), 6.0) * 0.9;
    float flick = 0.85 + 0.15 * fbm2(vec2(a * 3.0 + uTime * 0.7, r * 4.0), 3);
    vec3 col = vec3(1.0, 0.82, 0.55) * (ring + arc * flick) * 0.6 + vec3(1.0, 0.45, 0.15) * arc2 * flick * 0.5;
    if (r < 1.0) col = vec3(0.0);
    gl_FragColor = vec4(col, 1.0);
  }`;

const PLANE_VERT = (scaleU: string) => /* glsl */ `
  varying vec2 vP; uniform float ${scaleU};
  void main(){ vP = position.xy * ${scaleU}; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

interface HoleView {
  data: BlackHoleInit; group: THREE.Group; rings: GravityRings; unis: { value: number }[];
  dust: THREE.Points; dustPos: THREE.BufferAttribute; dustCap: number;
}

export class BlackHoles {
  readonly group = new THREE.Group();
  views: HoleView[] = [];
  private pxUniform = { value: 1 };

  build(init: InitMsg): void {
    this.clear();
    init.world.black_holes.forEach((h, i) => {
      const g = new THREE.Group(); g.position.set(h.pos[0], h.pos[1], 0);
      const uTime = { value: 0 }; const uTime2 = { value: 0 };
      // Event horizon: pitch black, writes depth so the disk's far half passes behind it.
      const hz = new THREE.Mesh(new THREE.SphereGeometry(h.kill_radius, 48, 32), new THREE.MeshBasicMaterial({ color: 0x000000 }));
      g.add(hz);
      // Tilted accretion disk (back half occluded by the horizon sphere, front half drawn over it).
      const diskMat = new THREE.ShaderMaterial({
        uniforms: { uTime, uInner: { value: h.disk_inner }, uOuter: { value: h.disk_outer } },
        vertexShader: PLANE_VERT('uOuter'), fragmentShader: DISK_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      });
      const disk = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), diskMat);
      disk.scale.set(h.disk_outer, h.disk_outer, 1); disk.rotation.x = -1.18; disk.rotation.z = 0.12;
      g.add(disk);
      // Camera-facing lensing halo (photon ring + arcs of the lensed far-side disk).
      const haloSize = h.kill_radius * 3.4;
      const haloMat = new THREE.ShaderMaterial({
        uniforms: { uTime: uTime2, uKill: { value: h.kill_radius }, uOuter: { value: haloSize } },
        vertexShader: PLANE_VERT('uOuter'), fragmentShader: HALO_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const halo = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), haloMat);
      halo.scale.set(haloSize, haloSize, 1); halo.position.z = h.kill_radius * 0.6; halo.rotation.z = 0.12;
      g.add(halo);
      const rings = new GravityRings([h.pos[0], h.pos[1]], h.kill_radius * 1.5, h.grav_radius, i * 2.3);
      // Backend-driven dust (positions come straight from frame.dust[i]).
      const cap = Math.max(init.world.dust.per_hole, 1) * 2;
      const dg = new THREE.BufferGeometry();
      const pa = new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
      dg.setAttribute('position', pa); dg.setDrawRange(0, 0);
      const dm = new THREE.ShaderMaterial({
        uniforms: {
          uCenter: { value: new THREE.Vector2(h.pos[0], h.pos[1]) }, uKill: { value: h.kill_radius },
          uOuter: { value: h.grav_radius }, uPx: this.pxUniform,
        },
        vertexShader: /* glsl */ `
          uniform vec2 uCenter; uniform float uKill, uOuter, uPx; varying vec3 vCol;
          void main(){
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            float d = length(position.xy - uCenter);
            float t = clamp((d - uKill) / (uOuter - uKill), 0.0, 1.0);
            vec3 hotc = vec3(1.0, 0.9, 0.7); vec3 coolc = vec3(1.0, 0.35, 0.08);
            vCol = mix(hotc, coolc, pow(t, 0.5)) * (0.9 + 2.2 * (1.0 - t)) * smoothstep(1.0, 1.25, d / uKill);
            gl_PointSize = clamp((1.6 + 3.2 * (1.0 - t)) * uPx * 0.5, 1.5, 7.0);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vCol;
          void main(){ float d = length(gl_PointCoord * 2.0 - 1.0); float a = smoothstep(1.0, 0.1, d);
            gl_FragColor = vec4(vCol * a, 1.0); }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const dust = new THREE.Points(dg, dm); dust.frustumCulled = false; dust.renderOrder = 5;
      this.group.add(g, rings.mesh, dust);
      this.views.push({ data: h, group: g, rings, unis: [uTime, uTime2], dust, dustPos: pa, dustCap: cap });
    });
  }

  update(time: number, dust: number[][], pulls: number[], dpr: number): void {
    this.pxUniform.value = dpr;
    this.views.forEach((v, i) => {
      v.unis[0].value = time; v.unis[1].value = time;
      v.rings.update(time, pulls[i] ?? 0);
      const src = dust[i];
      if (src) {
        const n = Math.min(Math.floor(src.length / 2), v.dustCap);
        const arr = v.dustPos.array as Float32Array;
        for (let k = 0; k < n; k++) { arr[k * 3] = src[k * 2]; arr[k * 3 + 1] = src[k * 2 + 1]; arr[k * 3 + 2] = 0; }
        v.dustPos.needsUpdate = true; v.dust.geometry.setDrawRange(0, n);
      }
    });
  }

  clear(): void {
    this.group.children.slice().forEach((ch) => { this.group.remove(ch); disposeTree(ch); });
    this.views = [];
  }
}
