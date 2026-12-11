// Phase 1 set dressing: launch pad, gantry tower, lamps, local ground, hills, haze and parallax clouds.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { InitMsg, FrameMsg } from '../net/protocol';
import { GLSL_NOISE, disposeTree, glowSprite, rand1, smoothstep } from './common';
import type { SkyState } from './sky';

function beam(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.BufferGeometry {
  const len = a.distanceTo(b);
  const g = new THREE.BoxGeometry(t, len, t);
  const m = new THREE.Matrix4();
  const dir = b.clone().sub(a).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  m.compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
  g.applyMatrix4(m);
  return g;
}

function hillGeometry(width: number, base: number, amp: number, seed: number): THREE.ShapeGeometry {
  const s = new THREE.Shape(); const n = 90;
  s.moveTo(-width / 2, base - 40);
  for (let i = 0; i <= n; i++) {
    const x = -width / 2 + (i / n) * width;
    const y = base + amp * (0.45 * Math.sin(i * 0.23 + seed) + 0.3 * Math.sin(i * 0.61 + seed * 2) + 0.25 * rand1(i + seed * 17));
    s.lineTo(x, y);
  }
  s.lineTo(width / 2, base - 40); s.closePath();
  return new THREE.ShapeGeometry(s);
}

export class PadScene {
  readonly group = new THREE.Group();
  private arm: THREE.Group | null = null; private armT = 0;
  private blink: THREE.Sprite[] = []; private padLights: THREE.Sprite[] = [];
  private cloudU: { uTime: { value: number }; uFade: { value: number }; uDrift: { value: number } }[] = [];
  private ground!: THREE.Mesh; private hazeU = { uFade: { value: 1 }, uColor: { value: new THREE.Color() } };
  private groundU = { uFade: { value: 1 }, uHaze: { value: new THREE.Color() } };
  private solids: THREE.Group = new THREE.Group();
  private lampBeams: THREE.Mesh[] = [];
  private hillMats: THREE.MeshBasicMaterial[] = [];

  build(init: InitMsg): void {
    this.clear();
    const L = init.world.launch;
    const root = new THREE.Group(); root.position.set(L.pad_pos[0], L.pad_pos[1], 0);
    this.group.add(root); root.add(this.solids);

    // ---- local flat ground (fades away as the rocket climbs) ----
    const gMat = new THREE.ShaderMaterial({
      uniforms: this.groundU, transparent: true, depthWrite: true,
      vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */ `
        ${GLSL_NOISE}
        uniform float uFade; uniform vec3 uHaze; varying vec3 vW;
        void main(){
          vec2 p = vW.xz;
          float cd = length(cameraPosition - vW);
          float fine = 1.0 - smoothstep(60.0, 300.0, cd);
          float n = fbm2(p * 0.05, 5), d = fbm2(p * 0.6, 4), f = fbm2(p * 3.5, 3) * fine;
          vec3 grass = mix(vec3(0.10, 0.22, 0.07), vec3(0.20, 0.34, 0.11), n);
          vec3 dirt = vec3(0.30, 0.24, 0.16);
          vec3 col = mix(grass, dirt, smoothstep(0.55, 0.7, d));
          col *= 0.8 + 0.35 * f;
          float padD = max(abs(vW.x) - 36.0, abs(vW.z) - 26.0);
          col = mix(col, vec3(0.16, 0.15, 0.14), (1.0 - smoothstep(0.0, 40.0, padD)) * 0.7); // scorched apron
          float r = length(vW.xz);
          float edge = smoothstep(120.0, 235.0, r);
          float haze = clamp(1.0 - exp(-cd * 0.0035), 0.0, 1.0);
          col = mix(col * (0.35 + 0.9 * max(dot(vec3(0.0,1.0,0.0), normalize(vec3(-0.4,1.0,0.5))),0.0)), uHaze, max(edge, haze * 0.8));
          gl_FragColor = vec4(col, uFade * (1.0 - smoothstep(205.0, 238.0, r)));
        }`,
    });
    this.ground = new THREE.Mesh(new THREE.CircleGeometry(240, 72).rotateX(-Math.PI / 2), gMat);
    this.ground.position.y = -0.05; this.ground.renderOrder = -20;
    root.add(this.ground);

    // ---- concrete pad + mount ----
    const concrete = new THREE.MeshStandardMaterial({ color: 0x5b626b, roughness: 0.9, metalness: 0.05 });
    const slab = new THREE.Mesh(new THREE.BoxGeometry(60, 3, 40), concrete); slab.position.y = -1.5;
    const mount = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 7.5, 1.0, 24), new THREE.MeshStandardMaterial({ color: 0x2d3239, roughness: 0.6, metalness: 0.6 }));
    mount.position.y = 0.5;
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xffb020 });
    const stripes: THREE.BufferGeometry[] = [];
    for (let i = -2; i <= 2; i++) stripes.push(new THREE.BoxGeometry(2.4, 0.06, 0.5).translate(i * 11, 0.04, 19.4));
    for (let i = -2; i <= 2; i++) stripes.push(new THREE.BoxGeometry(2.4, 0.06, 0.5).translate(i * 11, 0.04, -19.4));
    this.solids.add(slab, mount, new THREE.Mesh(mergeGeometries(stripes)!, stripeMat));
    // storage tanks
    const tankM = new THREE.MeshStandardMaterial({ color: 0xdfe5ea, roughness: 0.4, metalness: 0.6 });
    for (let i = 0; i < 2; i++) {
      const tk = new THREE.Mesh(new THREE.CapsuleGeometry(2.6, 9, 6, 16), tankM);
      tk.rotation.z = Math.PI / 2; tk.position.set(30 + i * 0, 3, -9 - i * 7.5); this.solids.add(tk);
    }

    // ---- gantry tower (merged lattice) ----
    const to = L.tower_offset; const H = L.tower_height; const hw = 3.6;
    const geos: THREE.BufferGeometry[] = [];
    const corners = [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]];
    for (const [cx, cz] of corners) geos.push(beam(new THREE.Vector3(cx, 0, cz), new THREE.Vector3(cx, H, cz), 0.8));
    const levels = Math.max(4, Math.round(H / 7));
    for (let i = 0; i <= levels; i++) {
      const y = (i / levels) * H;
      for (let k = 0; k < 4; k++) {
        const a = corners[k], b = corners[(k + 1) % 4];
        geos.push(beam(new THREE.Vector3(a[0], y, a[1]), new THREE.Vector3(b[0], y, b[1]), 0.45));
        if (i < levels) {
          const y2 = ((i + 1) / levels) * H; const flip = (i + k) % 2 === 0;
          geos.push(beam(new THREE.Vector3(a[0], flip ? y : y2, a[1]), new THREE.Vector3(b[0], flip ? y2 : y, b[1]), 0.3));
        }
      }
    }
    const towerMat = new THREE.MeshStandardMaterial({ color: 0xc23a2a, roughness: 0.55, metalness: 0.5 });
    const tower = new THREE.Mesh(mergeGeometries(geos)!, towerMat); tower.position.set(to[0], to[1], 0);
    this.solids.add(tower);
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 9, 8), new THREE.MeshStandardMaterial({ color: 0xaaaaaa })); rod.position.set(to[0], H + 4.5, 0);
    this.solids.add(rod);
    const top = glowSprite(0xff2a1a, 6, 1); top.position.set(to[0], H + 9, 0); this.blink.push(top); root.add(top);
    // swing arm
    const arm = new THREE.Group(); arm.position.set(to[0] + hw, H * 0.66, 0);
    const armLen = Math.max(8, Math.abs(to[0]) - hw - 2.4);
    const armMesh = new THREE.Mesh(new THREE.BoxGeometry(armLen, 1.6, 2.4), towerMat); armMesh.position.x = armLen / 2;
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.2, 3.0), new THREE.MeshStandardMaterial({ color: 0x333a44, metalness: 0.7, roughness: 0.4 }));
    clamp.position.x = armLen + 0.4; arm.add(armMesh, clamp);
    this.arm = arm; this.solids.add(arm);

    // ---- floodlights (emissive heads, flares, faint light shafts) ----
    const poleM = new THREE.MeshStandardMaterial({ color: 0x3a4048, metalness: 0.6, roughness: 0.5 });
    const lampPos: [number, number][] = [[-44, 18], [44, 18], [-44, -18], [44, -18], [22, 22], [-12, 22]];
    lampPos.forEach(([x, z], i) => {
      const h = 20 + (i % 2) * 4;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, h, 8), poleM); pole.position.set(x, h / 2, z);
      const head = new THREE.Mesh(new THREE.BoxGeometry(3, 0.7, 1.6), new THREE.MeshBasicMaterial({ color: 0xfff2d0 })); head.position.set(x, h + 0.4, z);
      this.solids.add(pole, head);
      const fl = glowSprite(0xfff0c8, 6, 0.9); fl.position.set(x, h + 0.6, z + 0.6); root.add(fl); this.padLights.push(fl);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(7, h + 6, 20, 1, true), new THREE.MeshBasicMaterial({
        color: 0xfff0c0, transparent: true, opacity: 0.018, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      cone.position.set(x * 0.8, (h + 6) / 2 - 3, z * 0.5);
      cone.rotation.set(0, 0, Math.atan2(x * 0.2, h) * 0.0); this.lampBeams.push(cone); root.add(cone);
    });
    // perimeter beacons
    for (let i = 0; i < 12; i++) {
      const x = -27 + (i % 6) * 10.8; const z = i < 6 ? 19 : -19;
      const s = glowSprite(i % 2 ? 0xffa030 : 0x40d8ff, 3.2, 0.9); s.position.set(x, 0.8, z); root.add(s); this.blink.push(s);
    }

    // ---- hills (silhouettes), haze, cloud layers ----
    const hills = [
      { z: -230, base: 6, amp: 34, col: 0x2c4a58, seed: 1 }, { z: -340, base: 14, amp: 52, col: 0x445f78, seed: 5 },
      { z: -480, base: 22, amp: 64, col: 0x6c86a6, seed: 9 },
    ];
    for (const h of hills) {
      const mat = new THREE.MeshBasicMaterial({ color: h.col, transparent: true, depthWrite: false });
      const m = new THREE.Mesh(hillGeometry(1800, h.base, h.amp, h.seed), mat); m.position.set(0, 0, h.z); m.renderOrder = -15;
      root.add(m); this.hillMats.push(mat);
    }
    const haze = new THREE.Mesh(new THREE.PlaneGeometry(2600, 260), new THREE.ShaderMaterial({
      uniforms: this.hazeU, transparent: true, depthWrite: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform float uFade; uniform vec3 uColor; varying vec2 vUv;
        void main(){ float a = pow(1.0 - abs(vUv.y - 0.3) / 0.7, 2.0) * 0.75 * uFade; gl_FragColor = vec4(uColor, a * step(vUv.y, 1.0)); }`,
    }));
    haze.position.set(0, 55, -200); haze.renderOrder = -14; root.add(haze);

    const layers = [{ z: -70, y: 110, n: 6, w: 260, h: 60 }, { z: -190, y: 190, n: 7, w: 420, h: 90 }, { z: -420, y: 330, n: 7, w: 720, h: 150 }];
    layers.forEach((l, li) => {
      for (let i = 0; i < l.n; i++) {
        const u = { uTime: { value: 0 }, uFade: { value: 1 }, uDrift: { value: rand1(li * 10 + i) * 50 } };
        const m = new THREE.Mesh(new THREE.PlaneGeometry(l.w, l.h), new THREE.ShaderMaterial({
          uniforms: u, transparent: true, depthWrite: false,
          vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
          fragmentShader: /* glsl */ `
            ${GLSL_NOISE}
            uniform float uTime, uFade, uDrift; varying vec2 vUv;
            void main(){
              vec2 p = vUv * vec2(3.0, 1.4) + vec2(uDrift + uTime * 0.01, uDrift * 0.3);
              float n = fbm2(p * 1.6, 6);
              vec2 c = (vUv - 0.5) * 2.0;
              float shape = 1.0 - smoothstep(0.35, 1.0, length(c * vec2(0.9, 1.4)));
              float a = smoothstep(0.38, 0.72, n) * shape;
              float shade = 0.78 + 0.22 * smoothstep(0.3, 0.8, vUv.y + (n - 0.5));
              gl_FragColor = vec4(vec3(0.96, 0.97, 1.0) * shade, a * 0.88 * uFade);
            }`,
        }));
        m.position.set((rand1(li * 31 + i * 7) * 2 - 1) * (l.w * 1.4), l.y + (rand1(li * 13 + i * 3) - 0.3) * l.h * 1.6, l.z - i * 3);
        m.renderOrder = -12 + li; root.add(m); this.cloudU.push(u);
      }
    });
  }

  update(time: number, dt: number, f: FrameMsg, sky: SkyState, nearEarth: boolean): void {
    const alt = f.rocket.altitude;
    const fade = nearEarth ? (1 - smoothstep(120, 420, alt)) * Math.min(1, sky.atmos * 2.2) : 0;
    const show = fade > 0.003;
    this.group.visible = true;
    this.ground.visible = show;
    this.groundU.uFade.value = fade;
    this.groundU.uHaze.value.setRGB(sky.horizon[0], sky.horizon[1], sky.horizon[2], THREE.SRGBColorSpace);
    this.hazeU.uFade.value = fade; this.hazeU.uColor.value.copy(this.groundU.uHaze.value);
    for (const m of this.hillMats) {
      m.opacity = fade;
      m.visible = show;
    }
    for (const u of this.cloudU) { u.uTime.value = time; u.uFade.value = Math.min(1, sky.atmos * 1.6) * (1 - smoothstep(900, 2600, alt)) * (nearEarth ? 1 : 0); }
    // arm swings away once the engine is lit / rocket rises (cosmetic)
    const retract = f.rocket.thrust > 0.3 || alt > 3 || f.phase !== 'launch' ? 1 : 0;
    this.armT += (retract - this.armT) * Math.min(1, dt * 1.4);
    if (this.arm) this.arm.rotation.y = this.armT * 1.35;
    // blinking beacons
    this.blink.forEach((s, i) => {
      const on = Math.sin(time * 3 + i * 1.7) > -0.2 ? 1 : 0.15;
      (s.material as THREE.SpriteMaterial).opacity = on * (show ? 1 : 0.0);
    });
    this.padLights.forEach((s) => { (s.material as THREE.SpriteMaterial).opacity = 0.6 * fade; });
    for (const b of this.lampBeams) b.visible = show;
    this.solids.visible = alt < 2600;
  }

  clear(): void {
    this.group.children.slice().forEach((ch) => { this.group.remove(ch); disposeTree(ch); });
    this.blink = []; this.padLights = []; this.cloudU = []; this.hillMats = []; this.lampBeams = [];
    this.solids = new THREE.Group(); this.arm = null; this.armT = 0;
  }
}
