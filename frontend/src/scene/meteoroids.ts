import * as THREE from 'three';
import { rand1 } from './common';

const CAP = 128;
const TRAIL = 22;

function rockGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + 0.32 * (rand1(Math.round(v.x * 9) * 31 + Math.round(v.y * 9) * 17 + Math.round(v.z * 9) * 7) - 0.5)
      + 0.22 * Math.sin(v.x * 3.1 + v.y * 2.3) * Math.cos(v.z * 2.7);
    v.multiplyScalar(k); p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

export class Meteoroids {
  readonly group = new THREE.Group();
  private mesh: THREE.InstancedMesh;
  private trails: THREE.LineSegments;
  private tPos: Float32Array; private tCol: Float32Array;
  private hist: Float32Array[] = []; private histLen: number[] = [];
  private frameN = 0;
  private dummy = new THREE.Object3D();
  private q = new THREE.Quaternion();

  constructor() {
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0.05, flatShading: true });
    this.mesh = new THREE.InstancedMesh(rockGeometry(), mat, CAP);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.count = 0;
    const col = new THREE.Color();
    for (let i = 0; i < CAP; i++) {
      const t = rand1(i + 5);
      col.setHSL(0.07 + 0.04 * t, 0.15 + 0.2 * rand1(i + 9), 0.28 + 0.2 * rand1(i + 3));
      this.mesh.setColorAt(i, col);
      this.hist.push(new Float32Array(TRAIL * 2)); this.histLen.push(0);
    }
    this.tPos = new Float32Array(CAP * (TRAIL - 1) * 2 * 3);
    this.tCol = new Float32Array(CAP * (TRAIL - 1) * 2 * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.tPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.tCol, 3).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.trails = new THREE.LineSegments(g, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.trails.frustumCulled = false; this.trails.renderOrder = 6;
    this.group.add(this.mesh, this.trails);
  }

  /** meteoroids: [[x,y,vx,vy,radius,spin_phase], ...] straight from the backend. */
  update(m: number[][]): void {
    const n = Math.min(m.length, CAP);
    this.mesh.count = n;
    this.frameN++;
    let seg = 0;
    for (let i = 0; i < n; i++) {
      const [x, y, , , r, ph] = m[i];
      const d = this.dummy;
      d.position.set(x, y, 0);
      const ax = rand1(i * 3 + 1) - 0.5, ay = rand1(i * 3 + 2) - 0.5, az = rand1(i * 3 + 3) - 0.5;
      const axis = new THREE.Vector3(ax, ay, az + 0.3).normalize();
      this.q.setFromAxisAngle(axis, ph); d.quaternion.copy(this.q);
      const s = r;
      d.scale.set(s * (0.85 + 0.3 * rand1(i + 40)), s * (0.7 + 0.3 * rand1(i + 50)), s * (0.8 + 0.3 * rand1(i + 60)));
      d.updateMatrix(); this.mesh.setMatrixAt(i, d.matrix);

      // trail history from backend positions (sampled every 2nd frame; reset on respawn jumps)
      const h = this.hist[i];
      if (this.histLen[i] > 0) {
        const jx = h[0] - x, jy = h[1] - y;
        if (jx * jx + jy * jy > 40 * 40) this.histLen[i] = 0;
      }
      if (this.histLen[i] === 0 || this.frameN % 2 === 0) {
        h.copyWithin(2, 0, (TRAIL - 1) * 2); h[0] = x; h[1] = y;
        this.histLen[i] = Math.min(TRAIL, this.histLen[i] + 1);
      } else { h[0] = x; h[1] = y; }
      const L = this.histLen[i];
      for (let k = 0; k < L - 1; k++) {
        const f0 = 1 - k / (TRAIL - 1), f1 = 1 - (k + 1) / (TRAIL - 1);
        const o = seg * 6; seg++;
        this.tPos[o] = h[k * 2]; this.tPos[o + 1] = h[k * 2 + 1]; this.tPos[o + 2] = 0;
        this.tPos[o + 3] = h[k * 2 + 2]; this.tPos[o + 4] = h[k * 2 + 3]; this.tPos[o + 5] = 0;
        const b0 = 0.28 * f0 * f0, b1 = 0.28 * f1 * f1;
        this.tCol[o] = b0 * 0.9; this.tCol[o + 1] = b0 * 0.75; this.tCol[o + 2] = b0 * 0.55;
        this.tCol[o + 3] = b1 * 0.9; this.tCol[o + 4] = b1 * 0.75; this.tCol[o + 5] = b1 * 0.55;
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    const g = this.trails.geometry;
    g.setDrawRange(0, seg * 2);
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  reset(): void { this.histLen.fill(0); }
}
