// Physika Nav-Oracle escape curve: glowing animated polyline + goal marker (all points from backend).
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Oracle } from '../net/protocol';

export class OracleView {
  readonly group = new THREE.Group();
  private glow: Line2; private core: Line2;
  private glowMat: LineMaterial; private coreMat: LineMaterial;
  private goal: THREE.Mesh; private goalU = { uTime: { value: 0 }, uA: { value: 1 }, uReady: { value: 0 } };
  private sig = '';

  constructor() {
    this.glowMat = new LineMaterial({ color: 0x20e0ff, linewidth: 9, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending });
    this.coreMat = new LineMaterial({ color: 0xbff6ff, linewidth: 2.6, dashed: true, dashSize: 14, gapSize: 7, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const g1 = new LineGeometry(); g1.setPositions([0, 0, 0, 0, 0, 0]);
    const g2 = new LineGeometry(); g2.setPositions([0, 0, 0, 0, 0, 0]);
    this.glow = new Line2(g1, this.glowMat); this.core = new Line2(g2, this.coreMat);
    this.glow.renderOrder = 30; this.core.renderOrder = 31; this.glow.frustumCulled = false; this.core.frustumCulled = false;
    this.goal = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.goalU, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uA, uReady; varying vec2 vP;
        void main(){
          float r = length(vP); float a = atan(vP.y, vP.x);
          float w = max(0.015, fwidth(r) * 1.4);
          float ring1 = 1.0 - smoothstep(w, w * 2.0, abs(r - 0.62));
          float pr = fract(uTime * 0.7); float ring2 = (1.0 - smoothstep(w, w * 3.0, abs(r - pr))) * (1.0 - pr);
          float cross = (1.0 - smoothstep(0.0, 0.03, min(abs(vP.x), abs(vP.y)))) * step(r, 0.9) * step(0.2, r);
          float tick = smoothstep(0.2, 0.0, abs(fract((a + uTime * 0.8) / 6.2831853 * 8.0) - 0.5)) * step(0.8, r) * step(r, 0.95);
          vec3 col = mix(vec3(0.2, 0.9, 1.0), vec3(0.4, 1.0, 0.6), uReady);
          float i = ring1 + ring2 * 1.2 + cross * 0.8 + tick;
          gl_FragColor = vec4(col * i * 1.8 * uA, 1.0);
        }`,
    }));
    this.goal.renderOrder = 32; this.goal.frustumCulled = false;
    this.group.add(this.glow, this.core, this.goal);
    this.group.visible = false;
  }

  setResolution(w: number, h: number): void {
    this.glowMat.resolution.set(w, h); this.coreMat.resolution.set(w, h);
  }

  update(o: Oracle, time: number, dt: number, viewHeight: number): void {
    const has = o.path.length >= 2;
    this.group.visible = has;
    if (!has) { this.sig = ''; return; }
    const first = o.path[0], last = o.path[o.path.length - 1];
    const sig = `${o.path.length}|${first[0]}|${first[1]}|${last[0]}|${last[1]}|${o.iter}`;
    if (sig !== this.sig) {
      this.sig = sig;
      const flat: number[] = [];
      for (const p of o.path) flat.push(p[0], p[1], 0);
      this.glow.geometry.dispose(); this.core.geometry.dispose();
      const a = new LineGeometry(); a.setPositions(flat); this.glow.geometry = a;
      const b = new LineGeometry(); b.setPositions(flat); this.core.geometry = b;
      this.core.computeLineDistances();
    }
    const ready = o.state === 'ready';
    this.coreMat.dashOffset -= dt * (ready ? 26 : 60);
    this.coreMat.opacity = ready ? 0.95 : 0.6 + 0.2 * Math.sin(time * 9);
    this.glowMat.opacity = ready ? 0.34 : 0.2;
    this.glowMat.color.setHex(ready ? 0x30ffb0 : 0x20c8ff);
    this.coreMat.color.setHex(ready ? 0xd8ffe8 : 0xbff6ff);
    const s = Math.max(10, viewHeight * 0.05);
    this.goal.position.set(o.goal[0], o.goal[1], 0.5); this.goal.scale.set(s, s, 1);
    this.goalU.uTime.value = time; this.goalU.uReady.value = ready ? 1 : 0; this.goalU.uA.value = ready ? 1 : 0.6;
  }
}
