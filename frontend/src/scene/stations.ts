import * as THREE from 'three';
import type { FrameMsg, InitMsg, StationInit } from '../net/protocol';
import { GLSL_NOISE, disposeTree, glowSprite } from './common';

const ZONE_FRAG = /* glsl */ `
  ${GLSL_NOISE}
  uniform float uTime, uR, uUsed, uIn, uBad; varying vec2 vP;
  void main(){
    float r = length(vP) / uR; if (r > 1.02) discard;
    float a = atan(vP.y, vP.x);
    float w = max(0.012, fwidth(r) * 1.3);
    float edge = 1.0 - smoothstep(w, w * 2.2, abs(r - 1.0));
    float inner = (1.0 - smoothstep(w, w * 2.0, abs(r - 0.82))) * 0.4;
    float ticks = smoothstep(0.35, 0.2, abs(fract((a + uTime * (0.2 + uIn * 0.6)) / 6.2831853 * 36.0) - 0.5)) * smoothstep(0.78, 0.9, r) * (1.0 - smoothstep(0.96, 1.0, r));
    float pulse = 0.65 + 0.35 * sin(uTime * (2.0 + uIn * 3.0));
    float fill = (1.0 - r) * 0.10 + 0.02;
    vec3 col = vec3(0.1, 0.9, 1.0);
    col = mix(col, vec3(1.0, 0.6, 0.15), uBad);
    float dim = mix(1.0, 0.16, uUsed);
    float inten = (edge * 0.75 + inner * 0.7 + ticks * 0.55 + fill) * pulse * dim * (1.0 + uIn * 0.8);
    gl_FragColor = vec4(col * inten, 1.0);
  }`;

const BEAM_FRAG = /* glsl */ `
  uniform float uTime, uProg, uLen; varying vec2 vUv;
  void main(){
    float core = exp(-pow((vUv.y - 0.5) * 5.0, 2.0));
    float flow = fract(vUv.x * uLen * 0.12 - uTime * 2.2);
    float pulse = smoothstep(0.0, 0.15, flow) * smoothstep(0.55, 0.15, flow);
    vec3 col = mix(vec3(0.1, 0.9, 1.0), vec3(0.4, 1.0, 0.6), uProg);
    float inten = core * (0.9 + 2.2 * pulse) + 0.25 * exp(-pow((vUv.y - 0.5) * 2.0, 2.0));
    gl_FragColor = vec4(col * inten, 1.0);
  }`;

interface StationView {
  data: StationInit; group: THREE.Group; spin: THREE.Group; zone: THREE.Mesh;
  zoneU: { uTime: { value: number }; uUsed: { value: number }; uIn: { value: number }; uBad: { value: number } };
  glow: THREE.Sprite;
}

export class Stations {
  readonly group = new THREE.Group();
  views: StationView[] = [];
  private beam: THREE.Mesh; private beamU = { uTime: { value: 0 }, uProg: { value: 0 }, uLen: { value: 1 } };

  constructor() {
    this.beam = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: this.beamU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: BEAM_FRAG,
    }));
    this.beam.visible = false; this.beam.renderOrder = 12; this.beam.frustumCulled = false;
  }

  build(init: InitMsg): void {
    this.clear();
    this.group.add(this.beam);
    const metal = new THREE.MeshStandardMaterial({ color: 0xaeb8c4, metalness: 0.75, roughness: 0.35 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2a3340, metalness: 0.6, roughness: 0.5 });
    const panelM = new THREE.MeshStandardMaterial({ color: 0x1b3a7a, metalness: 0.5, roughness: 0.25, emissive: 0x0a2050, emissiveIntensity: 0.6 });
    const lamp = new THREE.MeshBasicMaterial({ color: 0x9ff4ff });
    init.world.stations.forEach((s) => {
      const g = new THREE.Group();
      const tilt = new THREE.Group(); tilt.rotation.x = 0.75;
      const spin = new THREE.Group();
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 9, 20), metal);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.8, 3, 16), dark); cap.position.y = 6;
      const cap2 = cap.clone(); cap2.position.y = -6; cap2.rotation.x = Math.PI;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(8.5, 0.9, 12, 48), metal); ring.rotation.x = Math.PI / 2;
      spin.add(hub, cap, cap2, ring);
      for (let k = 0; k < 4; k++) {
        const sp = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.5, 0.6), dark);
        const a = (k * Math.PI) / 2; sp.position.set(Math.cos(a) * 4.3, 0, Math.sin(a) * 4.3); sp.rotation.y = -a;
        spin.add(sp);
      }
      for (let k = 0; k < 12; k++) {
        const l = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.7), lamp);
        const a = (k * Math.PI * 2) / 12; l.position.set(Math.cos(a) * 8.5, 0.95, Math.sin(a) * 8.5); spin.add(l);
      }
      tilt.add(spin);
      // solar panels on booms (do not spin)
      for (const sgn of [-1, 1]) {
        const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 7, 8), dark);
        boom.rotation.z = Math.PI / 2; boom.position.set(sgn * 12.5, 0, 0);
        const pan = new THREE.Mesh(new THREE.BoxGeometry(12, 0.25, 6.5), panelM); pan.position.set(sgn * 21, 0, 0);
        tilt.add(boom, pan);
      }
      g.add(tilt);
      const glow = glowSprite(0x77eaff, s.dock_radius * 0.9, 0.35); g.add(glow);
      const zoneU = { uTime: { value: 0 }, uUsed: { value: 0 }, uIn: { value: 0 }, uBad: { value: 0 } };
      const zone = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        uniforms: { ...zoneU, uR: { value: s.dock_radius } }, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `varying vec2 vP; uniform float uR; void main(){ vP = position.xy * uR; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: ZONE_FRAG,
      }));
      zone.scale.set(s.dock_radius * 1.02, s.dock_radius * 1.02, 1); zone.renderOrder = 8;
      // sizing: station is ~ (±22) units in model space -> scale to ~ dock_radius * 0.55
      tilt.scale.setScalar((s.dock_radius * 0.8) / 22);
      const parent = init.world.planets.find((p) => p.id === s.parent_id);
      const wrap = new THREE.Group(); wrap.add(g, zone);
      this.group.add(wrap);
      if (parent) this.group.add(orbitTrack(parent.pos, s.orbit_radius));
      this.views.push({ data: s, group: wrap, spin, zone, zoneU, glow });
    });
  }

  update(time: number, f: FrameMsg, rocketPos: [number, number]): void {
    this.views.forEach((v, i) => {
      const st = f.stations[i]; if (!st) return;
      v.group.position.set(st.pos[0], st.pos[1], 0);
      v.spin.rotation.y = time * 0.5 + i;
      v.zoneU.uTime.value = time;
      v.zoneU.uUsed.value = st.used ? 1 : 0;
      v.zoneU.uIn.value = st.in_dock_zone ? 1 : 0;
      v.zoneU.uBad.value = st.in_dock_zone && st.rel_speed > v.data.safe_rel_speed ? 1 : 0;
      (v.glow.material as THREE.SpriteMaterial).opacity = st.used ? 0.08 : 0.3;
    });
    const t = f.tether; const st = t ? f.stations[t.station] : null;
    if (t && st) {
      const dx = rocketPos[0] - st.pos[0], dy = rocketPos[1] - st.pos[1];
      const len = Math.hypot(dx, dy);
      this.beam.visible = len > 0.1;
      this.beam.position.set((rocketPos[0] + st.pos[0]) / 2, (rocketPos[1] + st.pos[1]) / 2, 0.5);
      this.beam.rotation.z = Math.atan2(dy, dx);
      this.beam.scale.set(len, 2.4 + 1.6 * Math.sin(time * 14) * 0.2, 1);
      this.beamU.uTime.value = time; this.beamU.uProg.value = t.progress; this.beamU.uLen.value = len;
    } else this.beam.visible = false;
  }

  clear(): void {
    this.group.children.slice().forEach((ch) => { this.group.remove(ch); if (ch !== this.beam) disposeTree(ch); });
    this.views = [];
  }
}

function orbitTrack(center: [number, number], r: number): THREE.Line {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 192; i++) { const a = (i / 192) * Math.PI * 2; pts.push(new THREE.Vector3(center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r, 0)); }
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  const l = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0x4fc8e8, dashSize: 6, gapSize: 9, transparent: true, opacity: 0.35, depthWrite: false }));
  l.computeLineDistances(); l.renderOrder = -5;
  return l;
}
