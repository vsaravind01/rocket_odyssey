import * as THREE from 'three';
import type { FrameMsg, InitMsg, ServerMessage } from './net/protocol';
import { BackendLink, type LinkStatus } from './net/socket';
import { ReplayPlayer } from './net/replay';
import { World } from './scene/world';
import { PostStack } from './post/composer';
import { CameraRig, FOV_DEG, type RigInput } from './camera/rig';
import { Hud } from './hud/hud';
import { Reticle } from './hud/reticle';
import { KeyboardInput } from './input';
import { Menu } from './menu';
import { loadSettings } from './settings';

const params = new URLSearchParams(location.search);
const replayUrl = params.get('replay');
const useMenu = !replayUrl && params.get('menu') !== '0';     // ?menu=0 skips the home menu (smoke tests, kiosks)
const wsUrl = params.get('ws') ?? `ws://${location.hostname || 'localhost'}:8765/ws`;

const canvas = document.getElementById('gl') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', alpha: false });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setClearColor(0x000000, 1);

const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.5, 40000);
camera.position.set(34, 2.5, 92);
const world = new World();
const post = new PostStack(renderer, world.scene, camera, 640, 360);
const rig = new CameraRig();
const hud = new Hud(document.getElementById('hud')!, !!replayUrl);
const reticle = new Reticle(document.getElementById('reticle') as HTMLCanvasElement);

let init: InitMsg | null = null;
let frame: FrameMsg | null = null;
let link: LinkStatus = replayUrl ? 'open' : 'connecting';
let frameCount = 0;
let earthIdx = 0;
let lifted = false;                    // mission in progress (the backend freezes it while the menu is open)
const settings = loadSettings();
let menu: Menu | null = null;

function onMessage(m: ServerMessage): void {
  if (m.type === 'init') {
    init = m; frame = null;
    earthIdx = Math.max(0, m.world.planets.findIndex((p) => p.id === m.world.earth_id));
    world.build(m); hud.setInit(m); rig.snap(); lifted = false; menu?.setReady(true);
    return;
  }
  if (!init) return;
  frame = m; frameCount++;
  if (!m.rocket.on_ground) lifted = true;
  for (const ev of m.events) {
    hud.onEvent(ev); world.handleEvent(ev, m);
    if (ev.type === 'restart') { rig.snap(); lifted = false; }
  }
}

// ---- transport ----
let player: ReplayPlayer | null = null;
let net: BackendLink | null = null;
let kb: KeyboardInput;
window.addEventListener('pagehide', () => { kb?.dispose(); net?.stop(); });
if (replayUrl) {
  player = new ReplayPlayer(onMessage, Number(params.get('replay_fps') ?? 60), params.get('replay_loop') !== '0');
  player.load(replayUrl).then((n) => console.info(`[replay] ${n} messages from ${replayUrl}`)).catch((e) => {
    console.error(e); hud.toast(`REPLAY LOAD FAILED: ${String(e.message ?? e)}`, 'bad');
  });
  kb = new KeyboardInput(() => { /* no socket in replay mode */ }, () => hud.toggleMath(), { onMap: () => hud.toggleMap() });
  (window as unknown as { __ro: unknown }).__ro = {
    seek: (i: number) => { player!.seek(i); rig.snap(); }, pause: (p = true) => { player!.paused = p; },
    get length() { return player!.length; }, get frames() { return frameCount; },
    toggleMath: () => hud.toggleMath(), toggleMap: () => hud.toggleMap(),
  };
} else {
  // Session handshake: the backend starts in its idle "menu" mode and only runs the mission after `start`.
  const sendSession = (): void => {
    net!.send({ type: 'settings', demo: settings.demo });
    if (menu?.isOpen) net!.send({ type: 'menu', open: true });
    else net!.send({ type: 'start', demo: settings.demo, restart: false });
  };
  net = new BackendLink(wsUrl, {
    onMessage,
    onStatus: (s) => { link = s; hud.setLink(s, wsUrl); if (s === 'open') sendSession(); },
    onPad: (a) => menu?.press(a),
  });
  kb = new KeyboardInput((m) => net!.send(m), () => hud.toggleMath(), { onMap: () => hud.toggleMap(), blocked: () => !!menu?.isOpen });
  if (useMenu) {
    menu = new Menu(document.getElementById('app')!, settings, {
      onPlay: () => { kb.releaseAll(); net!.send({ type: 'start', demo: menu!.demo, restart: true }); },
      onResume: () => { kb.releaseAll(); net!.send({ type: 'start', demo: menu!.demo, restart: false }); },
      onOpen: () => { kb.releaseAll(); net!.send({ type: 'menu', open: true }); },
      onSettings: (s) => { settings.demo = s.demo; net!.send({ type: 'settings', demo: s.demo }); },
    });
    menu.canResume = () => lifted && !!frame && frame.outcome === null;
    menu.setReady(false);
  }
  hud.setLink('connecting', wsUrl);
  net.start();
}

// ---- sizing ----
let dpr = 1;
function resize(): void {
  const w = window.innerWidth, h = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr); renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  post.resize(w, h, dpr); reticle.resize(w, h, dpr); world.oracle.setResolution(w * dpr, h * dpr);
}
window.addEventListener('resize', resize);
resize();

// ---- loop ----
let last = performance.now();
let time = 0;
let errored = false;
document.addEventListener('visibilitychange', () => { last = performance.now(); });

function rigInput(f: FrameMsg, i: InitMsg): RigInput {
  const r = f.rocket; const pad = i.world.launch.pad_pos;
  const nearEarth = r.nearest.kind === 'planet' && r.nearest.index === earthIdx
    && Math.hypot(r.pos[0] - pad[0], r.pos[1] - pad[1]) < 900;
  const lp = f.landing.pad;
  return {
    rocketPos: r.pos, rocketVel: r.vel, speed: r.speed, altitude: r.altitude, onEarthPad: nearEarth && f.phase === 'launch' || nearEarth && r.altitude < 200 && f.phase !== 'landing',
    padPos: pad, towerOffset: i.world.launch.tower_offset,
    landing: lp ? { active: f.landing.active, padPos: lp.pos, normalAngle: lp.normal_angle, dist: lp.dist } : null,
  };
}

function frameLoop(now: number): void {
  requestAnimationFrame(frameLoop);
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now; time += dt;
  try {
    player?.update(dt);
    if (init && frame) {
      const pose = rig.update(dt, rigInput(frame, init));
      const r = frame.rocket;
      let sx = 0, sy = 0;
      if (r.on_ground && r.thrust > 0.02) { // pad rumble also shakes the camera slightly (cosmetic)
        const a = 0.35 * Math.min(1, r.thrust * 1.5) * (rig.wGround);
        sx = Math.sin(time * 71) * a; sy = Math.sin(time * 59 + 1) * a * 0.7;
      }
      camera.position.set(pose.pos.x + sx, pose.pos.y + sy, pose.pos.z);
      camera.up.set(-Math.sin(pose.roll), Math.cos(pose.roll), 0);
      camera.lookAt(pose.look.x + sx, pose.look.y + sy, pose.look.z);
      camera.updateMatrixWorld();
      world.update(frame, { time, dt, camera, viewHeight: pose.viewHeight, pxScale: 1 }, pose.pos.z, pose.roll, dpr);
      post.setHoles(camera, world.holeScreenData());
      hud.update(frame, dt, link);
      menu?.setStatus(link, frame.input.device);
      reticle.draw(camera, frame, init, time, hud.mathVisible);
    }
    if (init && frame) post.render(dt);
    else { renderer.setRenderTarget(null); renderer.clear(); }
  } catch (e) {
    if (!errored) { errored = true; console.error('[render]', e); }
  }
}
requestAnimationFrame(frameLoop);
