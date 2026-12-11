import * as THREE from 'three';
import type { InitMsg, PlanetInit } from '../net/protocol';
import { GLSL_NOISE, SUN_DIR, c, disposeTree } from './common';
import { GravityRings } from './rings';

const KIND: Record<string, number> = { earth: 0, gas: 1, rock: 2, ice: 3, destination: 4 };

const VERT = /* glsl */ `
  varying vec3 vObj; varying vec3 vN; varying vec3 vW;
  void main(){
    vObj = position;
    vN = normalize(mat3(modelMatrix) * normal);
    vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const FRAG = /* glsl */ `
  ${GLSL_NOISE}
  uniform vec3 uBase, uAccent, uRim, uSun; uniform float uKind, uTime, uAtm, uSeed;
  varying vec3 vObj; varying vec3 vN; varying vec3 vW;
  float crater(vec3 p){
    vec3 ip = floor(p), fp = fract(p); float m = 1.0;
    for (int x=-1;x<=1;x++) for (int y=-1;y<=1;y++) for (int z=-1;z<=1;z++){
      vec3 g = vec3(float(x),float(y),float(z));
      vec3 o = vec3(hash31(ip+g), hash31(ip+g+7.1), hash31(ip+g+13.7));
      m = min(m, length(g + o - fp));
    }
    return m;
  }
  void main(){
    vec3 p = normalize(vObj);
    float camD = length(cameraPosition - vW);
    float fine = 1.0 - smoothstep(120.0, 700.0, camD);
    vec3 q = p + uSeed;
    vec3 col; float spec = 0.0;
    if (uKind < 0.5) { // earth: ocean + continents + clouds; the launch pad sits on land at +y
      float n = fbm3(q * 2.6, 6) + smoothstep(0.88, 0.995, p.y) * 0.7;
      float land = smoothstep(0.50, 0.53, n);
      float det = fbm3(vObj * 28.0, 5) * 0.6 + fbm3(vObj * 260.0, 3) * 0.4 * fine;
      vec3 ocean = mix(uBase * 0.55, uBase, fbm3(q * 9.0, 4));
      vec3 grass = mix(uAccent * 0.7, uAccent * 1.15, det);
      vec3 dry = mix(vec3(0.42, 0.34, 0.22), grass, smoothstep(0.54, 0.7, n));
      col = mix(ocean, dry, land);
      spec = (1.0 - land) * 0.5;
      float cl = fbm3(q * 4.5 + vec3(uTime * 0.004, 0.0, 0.0), 6);
      float clouds = smoothstep(0.52, 0.72, cl) * (1.0 - smoothstep(0.86, 0.96, p.y));
      col = mix(col, vec3(0.96, 0.98, 1.0), clouds * 0.85);
      spec *= 1.0 - clouds;
    } else if (uKind < 1.5) { // gas giant bands
      float warp = fbm3(q * vec3(2.0, 7.0, 2.0) + uTime * 0.01, 5);
      float b = sin(p.y * 22.0 + warp * 7.0) * 0.5 + 0.5;
      float b2 = sin(p.y * 55.0 + warp * 12.0) * 0.5 + 0.5;
      col = mix(uBase, uAccent, smoothstep(0.2, 0.8, b));
      col = mix(col, uBase * 0.55, b2 * 0.35);
      float storm = smoothstep(0.12, 0.0, length((vec2(p.x, p.y) - vec2(0.3, -0.25)) * vec2(1.0, 2.2)));
      col = mix(col, uRim * 1.1, storm * 0.6);
    } else if (uKind < 2.5) { // rocky, cratered
      float n = fbm3(q * 5.0, 6); float cr = crater(q * 7.0); float cr2 = crater(q * 19.0);
      col = mix(uBase * 0.7, uAccent, n);
      col *= 0.75 + 0.5 * smoothstep(0.05, 0.28, cr) * smoothstep(0.04, 0.2, cr2);
      col += uRim * 0.06 * smoothstep(0.28, 0.2, cr);
    } else if (uKind < 3.5) { // ice
      float n = fbm3(q * 4.0, 6); float cr = crater(q * 6.0);
      float cracks = smoothstep(0.03, 0.0, abs(fbm3(q * 9.0, 4) - 0.5));
      col = mix(uBase, uAccent, n);
      col = mix(col, vec3(0.95, 0.99, 1.0), smoothstep(0.55, 0.8, n) * 0.6);
      col = mix(col, uRim, cracks * 0.55);
      spec = 0.35 * smoothstep(0.1, 0.4, cr);
    } else { // destination: terrain with vegetation + polar-less continents, warm haze
      float n = fbm3(q * 3.2, 6) ; float det = fbm3(vObj * 22.0, 5);
      float land = smoothstep(0.46, 0.5, n);
      vec3 sea = uBase * 0.6;
      vec3 ground = mix(uAccent * 0.85, uAccent * 1.2, det);
      ground = mix(ground, vec3(0.5, 0.4, 0.3), smoothstep(0.6, 0.8, n) * 0.6);
      col = mix(sea, ground, land);
      float fineDet = fbm3(vObj * 120.0, 4) * fine; col *= 0.85 + 0.3 * fineDet;
      spec = (1.0 - land) * 0.35;
    }
    vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
    float ndl = dot(N, uSun);
    float diff = smoothstep(-0.12, 0.85, ndl);
    float term = exp(-pow(ndl * 4.0, 2.0)); // terminator tint
    vec3 lit = col * (0.035 + diff * 1.25);
    lit += uRim * term * 0.12 * uAtm;
    vec3 H = normalize(uSun + V);
    lit += vec3(1.0, 0.95, 0.85) * spec * pow(max(dot(N, H), 0.0), 60.0) * diff * 0.8;
    float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    lit += uRim * fres * (0.25 + 0.9 * uAtm) * (0.15 + diff);
    gl_FragColor = vec4(lit, 1.0);
  }`;

const ATM_FRAG = /* glsl */ `
  uniform vec3 uRim, uSun; uniform float uKl, uFade, uStrength;
  varying vec3 vN; varying vec3 vW;
  void main(){
    vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
    float k = max(-dot(N, V), 0.0);                    // back faces: 0 at silhouette -> 1 centre
    float g = pow(clamp(k / uKl, 0.0, 1.0), 2.2);
    vec3 dirOut = N;
    float lightK = 0.18 + 0.82 * smoothstep(-0.25, 0.6, dot(dirOut, uSun));
    gl_FragColor = vec4(uRim * g * lightK * uStrength * uFade, 1.0);
  }`;

export interface PlanetView {
  data: PlanetInit; group: THREE.Group; surface: THREE.Mesh; atmo: THREE.Mesh | null;
  rings: GravityRings; spin: number; shellR: number; unis: { uTime: { value: number } };
}

export class Planets {
  readonly group = new THREE.Group();
  views: PlanetView[] = [];
  private spinAcc: number[] = [];
  private geo = new THREE.SphereGeometry(1, 128, 96);

  build(init: InitMsg): void {
    this.clear();
    init.world.planets.forEach((p, i) => {
      const g = new THREE.Group(); g.position.set(p.pos[0], p.pos[1], 0);
      const uTime = { value: 0 };
      const atmThick = p.atmosphere.thickness;
      const mat = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: FRAG,
        uniforms: {
          uBase: { value: c(p.palette.base) }, uAccent: { value: c(p.palette.accent) }, uRim: { value: c(p.palette.rim) },
          uSun: { value: SUN_DIR }, uKind: { value: KIND[p.kind] ?? 2 }, uTime,
          uAtm: { value: atmThick > 0 ? 1 : 0.2 }, uSeed: { value: i * 3.7 + 1.3 },
        },
      });
      const surface = new THREE.Mesh(this.geo, mat); surface.scale.setScalar(p.radius);
      g.add(surface);
      // Atmosphere / rim glow shell (additive, back-faces).
      const shellR = p.radius + Math.max(atmThick * 0.75, p.radius * 0.05);
      const sMat = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: ATM_FRAG, side: THREE.BackSide, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uRim: { value: c(p.palette.rim) }, uSun: { value: SUN_DIR },
          uKl: { value: Math.sqrt(Math.max(1e-4, 1 - (p.radius / shellR) ** 2)) }, uFade: { value: 1 },
          uStrength: { value: atmThick > 0 ? 1.1 : 0.5 },
        },
      });
      const atmo = new THREE.Mesh(this.geo, sMat); atmo.scale.setScalar(shellR); g.add(atmo);
      const rings = new GravityRings([p.pos[0], p.pos[1]], p.radius * 1.12, p.grav_radius, i * 1.7);
      this.group.add(g, rings.mesh);
      this.views.push({ data: p, group: g, surface, atmo, rings, spin: p.spin, shellR, unis: { uTime } });
      this.spinAcc.push(0);
    });
  }

  update(time: number, dt: number, camPos: THREE.Vector3, pulls: number[], holdEarthSpin: boolean, earthIdx: number): void {
    this.views.forEach((v, i) => {
      v.unis.uTime.value = time;
      if (!(holdEarthSpin && i === earthIdx)) this.spinAcc[i] += v.spin * dt;
      v.surface.rotation.y = this.spinAcc[i];
      v.rings.update(time, pulls[i] ?? 0);
      if (v.atmo) {
        const d = camPos.distanceTo(v.group.position);
        // fade the shell out when the camera is inside it (ground observer)
        const f = THREE.MathUtils.smoothstep(d, v.shellR * 0.985, v.shellR * 1.12);
        (v.atmo.material as THREE.ShaderMaterial).uniforms.uFade.value = f;
        v.atmo.visible = f > 0.002;
      }
    });
  }

  clear(): void {
    this.group.children.slice().forEach((ch) => { this.group.remove(ch); disposeTree(ch); });
    this.views = []; this.spinAcc = [];
  }
}
