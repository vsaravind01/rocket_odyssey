import * as THREE from 'three';
import type { FrameMsg } from '../net/protocol';
import { glowSprite } from './common';

/** Visual scale of the rocket relative to its 12-unit design length (backend ROCKET_LENGTH is 16). */
export const ROCKET_K = 16 / 12;

/** Rocket model (nose along +y, authored at length 12 then scaled to `length`). Pose comes entirely from the backend frame. */
export class RocketView {
  readonly group = new THREE.Group();
  private model = new THREE.Group();
  private mats: THREE.MeshStandardMaterial[] = [];
  private nozzleGlow: THREE.Sprite;
  private engineLight: THREE.PointLight;
  flash = 0;
  private k = 1;

  constructor(length = 16, radius = 5.4) {
    const k = length / 12;
    const white = new THREE.MeshStandardMaterial({ color: 0xe8eef5, metalness: 0.35, roughness: 0.4 });
    const red = new THREE.MeshStandardMaterial({ color: 0xd8402a, metalness: 0.3, roughness: 0.45 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b323c, metalness: 0.7, roughness: 0.35 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x7fe4ff, emissive: 0x2aa8d0, emissiveIntensity: 0.9, metalness: 0.2, roughness: 0.1 });
    this.mats = [white, red, dark, glass];
    const rb = Math.min(1.9, radius * 0.45 * 12 / length);   // body radius in the unscaled 12-unit model
    const body = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb, 7, 24), white); body.position.y = -0.5;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(rb * 1.01, rb * 1.01, 1.2, 24), red); band.position.y = -2.4;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(rb, 3.2, 24), red); nose.position.y = 4.6;
    const bell = new THREE.Mesh(new THREE.CylinderGeometry(rb * 0.55, rb * 0.85, 1.6, 20), dark); bell.position.y = -4.8;
    const port = new THREE.Mesh(new THREE.SphereGeometry(0.55, 14, 10), glass); port.position.set(0, 1.4, rb * 0.85);
    this.model.add(body, band, nose, bell, port);
    for (let i = 0; i < 3; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3.2, 2.1), red);
      const a = (i * Math.PI * 2) / 3;
      fin.position.set(Math.sin(a) * (rb + 0.7), -3.6, Math.cos(a) * (rb + 0.7)); fin.rotation.y = a;
      this.model.add(fin);
    }
    this.model.scale.setScalar(k);
    this.group.add(this.model);
    this.k = k;
    this.nozzleGlow = glowSprite(0xffb060, 7, 0); this.nozzleGlow.position.y = -6.4 * k; this.group.add(this.nozzleGlow);
    this.engineLight = new THREE.PointLight(0xffa860, 0, 140, 1.6); this.engineLight.position.y = -9 * k; this.group.add(this.engineLight);
  }

  update(f: FrameMsg, time: number, dt: number, hide: boolean): void {
    const r = f.rocket;
    this.group.visible = !hide;
    let jx = 0, jy = 0;
    if (r.on_ground && r.thrust > 0.02) { // pad rumble: purely visual shake
      const a = 0.18 * Math.min(1, r.thrust * 1.5);
      jx = Math.sin(time * 91) * a + Math.sin(time * 53) * a * 0.6; jy = Math.sin(time * 77) * a * 0.5;
    }
    this.group.position.set(r.pos[0] + jx, r.pos[1] + jy, 0);
    this.group.rotation.z = r.angle;
    this.flash = Math.max(0, this.flash - dt * 2.4);
    const fl = this.flash;
    for (const m of this.mats) {
      if (m.emissive.getHex() === 0x2aa8d0) continue;
      m.emissive.setRGB(fl * 1.5, fl * 0.12, fl * 0.05); m.emissiveIntensity = 1;
    }
    const th = r.thrust;
    const flick = 0.85 + 0.15 * Math.sin(time * 60);
    (this.nozzleGlow.material as THREE.SpriteMaterial).opacity = Math.min(1, th * 1.2) * flick;
    this.nozzleGlow.scale.setScalar((5 + th * 9) * this.k);
    this.engineLight.intensity = th * 900 * this.k * flick;
  }
}
