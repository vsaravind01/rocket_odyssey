// Concentric dotted gravity-field rings that brighten and pulse amber/red as `pull` rises.
import * as THREE from 'three';

export class GravityRings {
  readonly mesh: THREE.Mesh;
  private u = {
    uTime: { value: 0 }, uPull: { value: 0 }, uInner: { value: 0 }, uOuter: { value: 1 },
    uCount: { value: 4 }, uSeed: { value: 0 },
  };

  constructor(center: [number, number], inner: number, outer: number, seed: number) {
    this.u.uInner.value = inner; this.u.uOuter.value = outer; this.u.uSeed.value = seed;
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vP; uniform float uOuter; void main(){ vP = position.xy * uOuter; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uPull, uInner, uOuter, uCount, uSeed; varying vec2 vP;
        void main(){
          float r = length(vP);
          if (r > uOuter * 1.001 || r < uInner) discard;
          float a = atan(vP.y, vP.x);
          float t = (r - uInner) / (uOuter - uInner);
          float idx = floor(t * uCount + 0.5);                  // nearest ring index (1..count)
          float ringR = uInner + (uOuter - uInner) * idx / uCount;
          float w = max(0.7, fwidth(r) * 1.1);
          float line = 1.0 - smoothstep(w * 0.5, w * 1.2, abs(r - ringR));
          if (idx < 1.0) line = 0.0;
          float n = floor(ringR * 0.22) * 2.0;                  // dots per ring
          float dir = mod(idx, 2.0) < 0.5 ? 1.0 : -1.0;
          float ph = a / 6.2831853 * n + dir * uTime * (0.25 + uPull * 1.5) + uSeed;
          float dotMask = smoothstep(0.30, 0.18, abs(fract(ph) - 0.5));
          float pulse = 0.5 + 0.5 * sin(uTime * (2.5 + uPull * 9.0) - idx * 1.3);
          float outerFade = 0.35 + 0.65 * (1.0 - t);             // inner rings slightly stronger
          vec3 cyan = vec3(0.15, 0.7, 0.95); vec3 amber = vec3(1.0, 0.62, 0.1); vec3 red = vec3(1.0, 0.16, 0.08);
          vec3 col = mix(cyan, amber, smoothstep(0.0, 0.5, uPull));
          col = mix(col, red, smoothstep(0.5, 1.0, uPull));
          float base = 0.20 * outerFade;
          float boost = uPull * (0.9 + 0.9 * pulse);
          float alpha = line * dotMask * (base + boost);
          float fill = uPull * 0.045 * (0.6 + 0.4 * pulse) * (1.0 - t * 0.5);
          gl_FragColor = vec4(col * (alpha * 2.0 + fill), 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.mesh.scale.set(outer, outer, 1);
    this.mesh.position.set(center[0], center[1], 0);
    this.mesh.renderOrder = -10;
  }

  update(time: number, pull: number): void {
    this.u.uTime.value = time; this.u.uPull.value = pull;
  }
}
