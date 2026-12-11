// Destination landing pad: terrain strip + illuminated pad with blinking beacons.
import * as THREE from 'three';
import type { FrameMsg, InitMsg } from '../net/protocol';
import { disposeTree, glowSprite, rand1 } from './common';

export class LandingPad {
  readonly group = new THREE.Group();
  private beacons: THREE.Sprite[] = [];
  private lamps: THREE.Mesh[] = [];
  private pillar: THREE.Mesh | null = null;
  private halfW = 26; private radius = 180;
  private planetIdx = -1;

  build(init: InitMsg): void {
    this.clear();
    const d = init.world.destination;
    this.halfW = d.pad_half_width;
    this.planetIdx = init.world.planets.findIndex((p) => p.id === d.planet_id);
    const pl = init.world.planets[this.planetIdx];
    this.radius = pl ? pl.radius : 180;
    const W = this.halfW;
    // Local frame: origin at pad centre on the surface, +y = outward normal, +x = tangent.
    const R = this.radius;
    const terrainMat = new THREE.MeshStandardMaterial({
      color: pl ? new THREE.Color(pl.palette.accent).multiplyScalar(0.7) : 0x556633, roughness: 1, metalness: 0, flatShading: true,
    });
    // Terrain band hugging the planet curvature, displaced outward, flattened under the pad.
    const N = 160; const span = Math.min(0.9, 520 / R); const pos: number[] = []; const idx: number[] = [];
    for (let i = 0; i <= N; i++) {
      const a = (i / N - 0.5) * 2 * span; // angle from pad
      const arc = Math.abs(a) * R;
      const flat = THREE.MathUtils.smoothstep(arc, W * 1.15, W * 2.4);
      const h = flat * (4.2 * (rand1(i * 1.3) - 0.35) + 5.5 * Math.sin(i * 0.37) * Math.cos(i * 0.11) + 3 * rand1(i * 7.7)) - 1.2;
      const rO = R + 0.0 + Math.max(h, -1.2) + 0.3; const rI = R - 14;
      pos.push(Math.sin(a) * rO - 0, Math.cos(a) * rO - R, 0.0, Math.sin(a) * rI, Math.cos(a) * rI - R, 0.0);
      pos.push(Math.sin(a) * rO, Math.cos(a) * rO - R, -26, Math.sin(a) * rI, Math.cos(a) * rI - R, -26);
    }
    for (let i = 0; i < N; i++) {
      const o = i * 4, n = (i + 1) * 4;
      // top surface strip: front (z=0) outer -> back (z=-26) outer
      idx.push(o, o + 2, n, n, o + 2, n + 2);
      // front face
      idx.push(o, n, o + 1, o + 1, n, n + 1);
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); tg.setIndex(idx); tg.computeVertexNormals();
    const terrain = new THREE.Mesh(tg, terrainMat); terrain.material.side = THREE.DoubleSide;
    this.group.add(terrain);
    // rocks scattered on the band
    const rockG = new THREE.IcosahedronGeometry(1, 0);
    const rockM = new THREE.MeshStandardMaterial({ color: 0x6a645c, roughness: 1, flatShading: true });
    for (let i = 0; i < 26; i++) {
      const a = (rand1(i + 3) - 0.5) * 2 * span * 0.9; const arc = Math.abs(a) * R;
      if (arc < W * 1.5) continue;
      const rk = new THREE.Mesh(rockG, rockM); const s = 0.8 + rand1(i + 9) * 3;
      rk.position.set(Math.sin(a) * (R + 0.4), Math.cos(a) * (R + 0.4) - R, 0.5 + rand1(i) * 3); rk.scale.set(s, s * 0.7, s);
      rk.rotation.set(i, i * 2, i * 3); rk.lookAt(rk.position.clone().add(new THREE.Vector3(0, 1, 0))); this.group.add(rk);
    }
    // pad slab
    const slab = new THREE.Mesh(new THREE.BoxGeometry(W * 2, 1.4, 24), new THREE.MeshStandardMaterial({ color: 0x70767f, roughness: 0.7, metalness: 0.2 }));
    slab.position.set(0, -0.3, -4); this.group.add(slab);
    const mark = new THREE.Mesh(new THREE.BoxGeometry(W * 1.6, 0.05, 6), new THREE.MeshBasicMaterial({ color: 0x1bd8c8 }));
    mark.position.set(0, 0.42, 6.5); this.group.add(mark);
    // beacons: pad ends + inner row
    const mk = (x: number, z: number, size: number) => {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.8, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3020 }));
      lamp.position.set(x, 1.1, z); this.group.add(lamp); this.lamps.push(lamp);
      const s = glowSprite(0xff3020, size, 1); s.position.copy(lamp.position); this.group.add(s); this.beacons.push(s);
    };
    mk(-W, 6.5, 8); mk(W, 6.5, 8);
    for (let i = -3; i <= 3; i++) mk((i / 3) * (W - 4), 7.2, 4);
    const pil = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 22, 8), new THREE.MeshBasicMaterial({ color: 0x1bd8c8, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
    pil.position.set(0, 11, 6.5); this.group.add(pil); this.pillar = pil;
  }

  update(time: number, f: FrameMsg, init: InitMsg): void {
    const pad = f.landing.pad;
    let px: number, py: number, na: number;
    if (pad) { px = pad.pos[0]; py = pad.pos[1]; na = pad.normal_angle; }
    else {
      const pl = init.world.planets[this.planetIdx]; if (!pl) { this.group.visible = false; return; }
      na = init.world.destination.pad_angle;
      px = pl.pos[0] - Math.sin(na) * pl.radius; py = pl.pos[1] + Math.cos(na) * pl.radius;
    }
    // terrain geometry is authored around the pad; its local origin is the pad centre and +y the outward normal.
    this.group.position.set(px, py, 0); this.group.rotation.z = na;
    const l = f.landing;
    this.group.visible = l.active || (pad?.dist ?? 1e9) < 1400;
    const state = l.aligned && l.speed_ok ? 2 : l.aligned || l.speed_ok ? 1 : 0;
    const col = state === 2 ? 0x30ff90 : state === 1 ? 0xffb020 : 0xff3020;
    const rate = state === 2 ? 2.0 : state === 1 ? 4.0 : 6.5;
    const on = Math.sin(time * rate * 2) > -0.1 ? 1 : 0.18;
    this.beacons.forEach((s, i) => {
      (s.material as THREE.SpriteMaterial).color.setHex(col);
      (s.material as THREE.SpriteMaterial).opacity = (i < 2 ? on : 0.25 + 0.75 * (Math.sin(time * rate * 2 + i * 0.9) > 0 ? 1 : 0.2));
    });
    this.lamps.forEach((m) => (m.material as THREE.MeshBasicMaterial).color.setHex(col));
    if (this.pillar) (this.pillar.material as THREE.MeshBasicMaterial).color.setHex(col);
    if (f.outcome === 'landed') this.beacons.forEach((s) => ((s.material as THREE.SpriteMaterial).color.setHex(0x30ff90)));
  }

  clear(): void {
    this.group.children.slice().forEach((ch) => { this.group.remove(ch); disposeTree(ch); });
    this.beacons = []; this.lamps = []; this.pillar = null;
  }
}
