import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const MAX_HOLES = 4;

const LensShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uHoles: { value: Array.from({ length: MAX_HOLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uAspect: { value: 1 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform vec4 uHoles[${MAX_HOLES}]; uniform float uAspect; varying vec2 vUv;
    void main(){
      vec2 uv = vUv;
      for (int i = 0; i < ${MAX_HOLES}; i++){
        vec4 h = uHoles[i];                 // xy centre (uv), z horizon radius (screen-height units), w strength 0..1
        if (h.w <= 0.0) continue;
        vec2 d = (uv - h.xy) * vec2(uAspect, 1.0);
        float r = length(d);
        float rE = h.z * 2.4;               // Einstein-ish radius
        float k = (rE * rE) / (r * r + rE * rE * 0.35);
        float fall = 1.0 - smoothstep(rE * 2.5, rE * 7.0, r);
        vec2 off = d * k * 0.55 * fall * h.w;
        uv -= off / vec2(uAspect, 1.0);
      }
      gl_FragColor = texture2D(tDiffuse, uv);
    }`,
};

// After bloom: keep the event horizon pitch black (bloom would otherwise leak glow over it).
const HorizonShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uHoles: LensShader.uniforms.uHoles, uAspect: LensShader.uniforms.uAspect,
  },
  vertexShader: LensShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform vec4 uHoles[${MAX_HOLES}]; uniform float uAspect; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      for (int i = 0; i < ${MAX_HOLES}; i++){
        vec4 h = uHoles[i]; if (h.w <= 0.0) continue;
        float r = length((vUv - h.xy) * vec2(uAspect, 1.0));
        c.rgb *= smoothstep(h.z * 0.96, h.z * 1.04, r);
      }
      gl_FragColor = c;
    }`,
};

export class PostStack {
  readonly composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private lens: ShaderPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, w: number, h: number) {
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.lens = new ShaderPass(LensShader);
    this.composer.addPass(this.lens);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.8, 0.55, 0.86);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new ShaderPass(HorizonShader));
    this.composer.addPass(new OutputPass());
  }

  resize(w: number, h: number, dpr: number): void {
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.lens.uniforms.uAspect.value = w / h;
  }

  /** Project black holes to screen space for the lensing pass. */
  setHoles(camera: THREE.PerspectiveCamera, holes: { x: number; y: number; r: number }[]): void {
    const arr = this.lens.uniforms.uHoles.value as THREE.Vector4[];
    const v = new THREE.Vector3();
    for (let i = 0; i < MAX_HOLES; i++) {
      const hole = holes[i];
      if (!hole) { arr[i].set(0, 0, 0, 0); continue; }
      v.set(hole.x, hole.y, 0).project(camera);
      const cx = v.x * 0.5 + 0.5, cy = v.y * 0.5 + 0.5;
      // radius in screen-height units: world radius / visible world height at the hole's depth
      const dist = camera.position.distanceTo(new THREE.Vector3(hole.x, hole.y, 0));
      const visH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const rs = hole.r / visH;
      const onScreen = cx > -0.6 && cx < 1.6 && cy > -0.6 && cy < 1.6 && v.z < 1;
      arr[i].set(cx, cy, rs, onScreen ? 1 : 0);
    }
  }

  render(dt: number): void { this.composer.render(dt); }
}
