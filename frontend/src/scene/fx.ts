// Cosmetic effects: thruster plume, pad/trail smoke, explosions, touchdown celebration.
// All spawn from backend positions/velocities; none of it influences the game state.
import * as THREE from 'three';
import type { FrameMsg } from '../net/protocol';
import { ParticlePool } from './particles';
import { ROCKET_K } from './rocket';

interface Debris { x: number; y: number; vx: number; vy: number; rot: number; spin: number; age: number; s: number }

export class Fx {
  readonly group = new THREE.Group();
  readonly glow = new ParticlePool(3500, true, 1.5);
  readonly smoke = new ParticlePool(1500, false, 0.6);
  private plumeAcc = 0; private smokeAcc = 0; private trailAcc = 0;
  private shock: THREE.Mesh; private shockU = { uT: { value: 2 }, uR: { value: 80 } };
  private debris: Debris[] = []; private debrisMesh: THREE.InstancedMesh; private dummy = new THREE.Object3D();
  private celebrate: { x: number; y: number; nx: number; ny: number; t: number } | null = null;

  constructor() {
    this.group.add(this.smoke.mesh, this.glow.mesh);
    this.shock = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.shockU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec2 vP; uniform float uR; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uT; varying vec2 vP;
        void main(){
          float r = length(vP); float rad = clamp(uT / 1.3, 0.0, 1.0); rad = 1.0 - pow(1.0 - rad, 3.0);
          float ring = exp(-pow((r - rad) * 14.0, 2.0)) * (1.0 - uT / 1.3);
          gl_FragColor = vec4(vec3(1.0, 0.7, 0.35) * ring * 2.5, 1.0);
        }`,
    }));
    this.shock.visible = false; this.shock.renderOrder = 22; this.shock.frustumCulled = false;
    this.group.add(this.shock);
    this.debrisMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.5, 0.35),
      new THREE.MeshStandardMaterial({ color: 0xc9d1da, metalness: 0.5, roughness: 0.5, emissive: 0x401006 }), 24);
    this.debrisMesh.count = 0; this.debrisMesh.frustumCulled = false;
    this.group.add(this.debrisMesh);
  }

  reset(): void {
    this.glow.clear(); this.smoke.clear(); this.debris = []; this.debrisMesh.count = 0;
    this.shock.visible = false; this.celebrate = null; this.shockU.uT.value = 2;
  }

  explode(x: number, y: number, vx: number, vy: number): void {
    for (let i = 0; i < 220; i++) {
      const a = Math.random() * Math.PI * 2; const sp = 6 + Math.random() * Math.random() * 90;
      this.glow.emit({
        x, y, vx: vx * 0.3 + Math.cos(a) * sp, vy: vy * 0.3 + Math.sin(a) * sp, life: 0.5 + Math.random() * 1.4,
        size0: 2 + Math.random() * 5, size1: 0.5, c0: [1, 0.9, 0.55], c1: [1, 0.25, 0.04], a0: 1, drag: 1.2,
      });
    }
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2; const sp = 3 + Math.random() * 28;
      this.smoke.emit({
        x, y, vx: vx * 0.2 + Math.cos(a) * sp, vy: vy * 0.2 + Math.sin(a) * sp, life: 2 + Math.random() * 2.5,
        size0: 6, size1: 34 + Math.random() * 20, c0: [0.35, 0.3, 0.28], c1: [0.1, 0.1, 0.11], a0: 0.55, drag: 1.4,
      });
    }
    this.glow.emit({ x, y, life: 0.35, size0: 40, size1: 150, c0: [1, 0.85, 0.6], c1: [1, 0.4, 0.1], a0: 1, seed: 0 });
    this.shockU.uT.value = 0; this.shock.visible = true;
    this.shock.position.set(x, y, 0); this.shock.scale.set(95, 95, 1);
    this.debris = [];
    for (let i = 0; i < 18; i++) {
      const a = Math.random() * Math.PI * 2; const sp = 8 + Math.random() * 40;
      this.debris.push({ x, y, vx: vx * 0.5 + Math.cos(a) * sp, vy: vy * 0.5 + Math.sin(a) * sp, rot: Math.random() * 6, spin: (Math.random() - 0.5) * 12, age: 0, s: 0.8 + Math.random() * 1.6 });
    }
  }

  startCelebration(x: number, y: number, normalAngle: number): void {
    this.celebrate = { x, y, nx: -Math.sin(normalAngle), ny: Math.cos(normalAngle), t: 0 };
  }

  update(f: FrameMsg, dt: number, rocketHidden: boolean): void {
    const earthAltRho = f.forces.rho;
    const r = f.rocket;
    const nx = -Math.sin(r.angle), ny = Math.cos(r.angle);
    const th = rocketHidden ? 0 : r.thrust;
    // ---- thruster plume (additive) ----
    if (th > 0.01) {
      this.plumeAcc += th * 260 * dt;
      const vac = 1 - Math.min(1, f.forces.rho);
      while (this.plumeAcc >= 1) {
        this.plumeAcc -= 1;
        const spread = (Math.random() - 0.5) * 0.28;
        const ca = Math.cos(spread), sa = Math.sin(spread);
        const dx = -(nx * ca - ny * sa), dy = -(nx * sa + ny * ca);
        const sp = 38 + Math.random() * 30 + th * 25;
        const back = 6.2 * ROCKET_K + Math.random() * dt * sp;
        this.glow.emit({
          x: r.pos[0] + dx * back, y: r.pos[1] + dy * back, vx: r.vel[0] * 0.25 + dx * sp, vy: r.vel[1] * 0.25 + dy * sp,
          life: 0.22 + Math.random() * 0.3 * (0.6 + th), size0: 1.9 * ROCKET_K * (0.6 + th * 0.6), size1: 0.5 + vac * 1.6,
          c0: [1, 0.96, 0.75], c1: [1, 0.3, 0.06], a0: 0.9, drag: 1.5,
        });
      }
    }
    // ---- pad smoke (volumetric-looking, normal blending) ----
    const low = r.altitude < 90 && r.thrust > 0.02 && !rocketHidden && f.forces.rho > 0.35;
    if (low) {
      const k = (1 - Math.min(1, r.altitude / 90));
      this.smokeAcc += r.thrust * (50 + 90 * k) * dt;
      while (this.smokeAcc >= 1) {
        this.smokeAcc -= 1;
        const dir = Math.random() < 0.5 ? -1 : 1;
        const sp = 6 + Math.random() * 26;
        const gy = Math.max(0.5, r.pos[1] - r.altitude + 1 + Math.random() * 3); // backend ground height under the rocket
        this.smoke.emit({
          x: r.pos[0] + dir * Math.random() * 5, y: gy, vx: dir * sp, vy: 1.5 + Math.random() * 7,
          life: 2.6 + Math.random() * 3, size0: 5 + Math.random() * 4, size1: 22 + Math.random() * 26,
          c0: [0.95, 0.88, 0.8], c1: [0.55, 0.57, 0.62], a0: 0.4, drag: 0.7,
        });
      }
    }
    // ---- climbing trail smoke (low altitude, thick air) ----
    if (th > 0.05 && earthAltRho > 0.25 && r.altitude > 8) {
      this.trailAcc += 40 * th * earthAltRho * dt;
      while (this.trailAcc >= 1) {
        this.trailAcc -= 1;
        this.smoke.emit({
          x: r.pos[0] - nx * 7 * ROCKET_K, y: r.pos[1] - ny * 7 * ROCKET_K, vx: r.vel[0] * 0.05 + (Math.random() - 0.5) * 6,
          vy: r.vel[1] * 0.05 + (Math.random() - 0.5) * 6, life: 2.5 + Math.random() * 2, size0: 3, size1: 14 + Math.random() * 8,
          c0: [0.9, 0.88, 0.85], c1: [0.6, 0.62, 0.68], a0: 0.3, drag: 1.0,
        });
      }
    }
    // ---- touchdown celebration ----
    if (this.celebrate) {
      const c = this.celebrate; c.t += dt;
      if (c.t < 5) {
        for (let i = 0; i < 4; i++) {
          const s = (Math.random() - 0.5) * 0.9; const ca = Math.cos(s), sa = Math.sin(s);
          const dx = c.nx * ca - c.ny * sa, dy = c.nx * sa + c.ny * ca; const sp = 20 + Math.random() * 40;
          this.glow.emit({
            x: c.x + (-c.ny) * (Math.random() - 0.5) * 30, y: c.y + c.nx * (Math.random() - 0.5) * 30 + 1,
            vx: dx * sp, vy: dy * sp, life: 1.4 + Math.random(), size0: 1.6, size1: 0.4,
            c0: Math.random() < 0.5 ? [0.3, 1, 0.6] : [1, 0.85, 0.3], a0: 1, drag: 0.8,
          });
        }
      } else this.celebrate = null;
    }
    // ---- shockwave + debris ----
    if (this.shock.visible) {
      this.shockU.uT.value += dt;
      if (this.shockU.uT.value > 1.3) this.shock.visible = false;
    }
    let n = 0;
    for (const d of this.debris) {
      d.age += dt; d.x += d.vx * dt; d.y += d.vy * dt; d.rot += d.spin * dt;
      const life = Math.max(0, 1 - d.age / 5);
      if (life <= 0 || n >= 24) continue;
      this.dummy.position.set(d.x, d.y, 0); this.dummy.rotation.set(d.rot * 0.7, d.rot * 0.4, d.rot);
      this.dummy.scale.setScalar(d.s * Math.min(1, life * 3));
      this.dummy.updateMatrix(); this.debrisMesh.setMatrixAt(n++, this.dummy.matrix);
    }
    this.debrisMesh.count = n; this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.glow.update(dt); this.smoke.update(dt);
  }
}
