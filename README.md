# Rocket Odyssey

A 2.5D space-flight game where **100% of the physics is Physika** (`.phyk`, compiled ahead of time to PyTorch)
and the visuals are Three.js. Lift off from Earth, cross a field of gravity wells, black holes, meteoroids and
orbiting refuel stations, then land on the Halcyon beacon pad.

```
physics/*.phyk ──(scripts/compile_physika.py: type-check + --print-code)──► backend/compiled_physics/*.py
                                                                                   │ imported, never re-compiled at runtime
 DualSense (pydualsense) / keyboard ─► backend (FastAPI, 60 Hz Physika sim) ──ws://localhost:8765/ws──► frontend (Vite + Three.js)
                   ▲  R2 resistance · rumble · lightbar ◄──┘            frames: state only; the browser never simulates
```

| Process | Stack | Port |
| --- | --- | --- |
| `backend/` | Python 3.10+ (tested 3.12), PyTorch, FastAPI/uvicorn WebSockets, pydualsense | `ws://localhost:8765/ws` |
| `frontend/` | TypeScript, Vite, Three.js (+ `UnrealBloomPass`), custom GLSL | `http://localhost:5173` |

## Setup

Requirements: Python 3.10+ (3.12 recommended), Node 20+, Git. The Physika compiler is installed from the official
repository, pinned to the revision this game was built and checked against.

```sh
# from this directory (rocket_odyssey/)
git clone https://github.com/deepforestsci/physika.git .physika
git -C .physika checkout 75f210d849d2adecea4c96fb24bbe4284542fc8b

python3.12 -m venv .venv
source .venv/bin/activate                     # Windows: .venv\Scripts\activate
python -m pip install -r requirements.txt -e ./.physika
physika --help                                 # the CLI used by the AOT build

# frontend
cd frontend && npm install && cd ..
```

DualSense on macOS needs the HIDAPI native library (`brew install hidapi`). `scripts/run_backend.sh` puts it on the
loader path for you. On Linux install `libhidapi-dev` and the pydualsense udev rule; on Windows the pydualsense wheel
ships `hidapi.dll`. If no controller can be opened the game silently uses the keyboard.

## Compile the physics (AOT)

```sh
python scripts/compile_physika.py             # type-checks every physics/*.phyk, writes backend/compiled_physics/*.py
python scripts/compile_physika.py --check     # exit 1 if the compiled modules are stale
```

For each file the script runs `physika physics/<name>.phyk` (the build fails on any type error), then
`physika physics/<name>.phyk --print-code`, and writes an importable module plus `manifest.json` (function
signatures + source hash). The `physika` CLI is **never** called while the game runs.

## Run the game

Two terminals:

```sh
# 1) backend  (60 Hz Physika simulation, ws://localhost:8765/ws)
./scripts/run_backend.sh                      # = python -m backend.server  (add --no-controller for keyboard only)

# 2) frontend (http://localhost:5173)
cd frontend && npm run dev
```

Open <http://localhost:5173>. The home menu offers **PLAY** and **SETTINGS** (it enables PLAY once the backend is up; `?menu=0` skips it).
`Tab` toggles the Physika Live Math HUD, `M` switches the nav map between SECTOR and LOCAL, `Esc` returns to the menu
(a mission in progress is frozen and can be resumed). Restart the backend after pulling new physics so it loads the rebuilt modules.

## Controls

| Action | DualSense | Keyboard (fallback, always available) |
| --- | --- | --- |
| Main engine, analog `0–1` | `R2` | `W` / `↑` / `Space` (ramped like a trigger) |
| Steer (rotational inertia; tilt on launch/landing) | Left stick X | `A` `D` / `←` `→` |
| Nav-Oracle escape/slingshot arc (hold) | `L1` | `Shift` |
| Demo-mode instant refuel (hold) | `R1` | `F` |
| Nav map zoom (sector / local) | – | `M` |
| Physika Live Math HUD | – | `Tab` |
| Menu / pause (and back out of it) | `Options` | `Esc` |
| Menu navigate / confirm / back | D-pad or L stick · `✕` · `○` | `↑↓` · `Enter` · `Esc` |
| Restart | via menu → Restart mission | `R` |

Haptics (DualSense):
- **R2 resistance** scales with the net gravitational pull on the rocket.
- **Rumble is proportional to the throttle actually applied** (zero thrust = silent; the heavy motor carries the engine's
  low thrum, the light motor its buzz). Black holes add an independent tidal wobble; docking and impacts add one-shot pulses.
- **Lightbar = gravity gauge**: red under strong pull (Earth's surface, near a planet or black hole), fading through yellow
  as the pull drops, green in open space with no pull. Below **20% fuel** it blinks red, from 1 Hz at 20% up to 8 Hz on an
  empty tank (rate proportional to the fuel left); docking flashes cyan, a crash flashes red.

**Settings → Full screen** fills the display for presenting (needs a click or key press, so use the keyboard or mouse for it; `Esc`/`F11` leaves it).

**Settings → Demo mode**: hold `R1` (keyboard `F`) to refuel instantly at any time (half a tank per second). It is a game
rule, not physics, and is off by default; the HUD shows a `DEMO` badge while it is on. The choice is remembered in the browser.

## Handling

Still Newtonian: velocity only changes by burning fuel (or by gravity and drag). The tuning leans slightly towards the
pilot: main engine **18 u/s²** (hover at ≈33% throttle on Earth), tank **150** fuel units, a **16-unit** rocket, and snappier
rotation. Turning torque is `10 · (1 + 0.9 · throttle)` with angular damping `3.0`, so a gimballed engine turns the nose
faster the harder it burns  (changing direction under thrust is easier), and a half turn takes about two seconds.
All of these live in `physics/world_step.phyk` (`thrust_max`, `torque_gain`, `gimbal_gain`, `ang_damp`, `hull_half`).

## The game

1. **Earth liftoff** – ground-observer camera at the pad. Hover thrust is ≈33%: below that the rocket rumbles on the
   pad, above it lifts off; the sky fades blue → violet → deep space.
2. **Deep space** – planets with dotted gravity rings (amber/red when you are inside), black holes with spiralling
   dust, meteoroids, and two orbiting stations (Alpha around Ember, Beta around Verdant). Dock below the safe relative
   speed (15 u/s) for a **one-time +37.5% partial refuel** per station. Hold `L1` and Physika's differentiable
   Nav-Oracle draws the minimum-fuel escape/slingshot arc.
3. **Halcyon landing** – the camera rotates into a surface-relative view with beacon lights. Touch down within
   `|tilt| < 12°`, `|vy| < 8`, `|vx| < 6` to land; anything else crashes. Empty tank = unpowered fall.

## Physika modules (`physics/`)

| File | What it computes (all in `.phyk`) |
| --- | --- |
| `world_step.phyk` | `world_step(...)`: fuel-gated thrust (`if fuel > 0.0`), fuel burn ∝ throttle, softened inverse-square gravity `a = G·M·(p−r)/(d²+ε²)^{3/2}` inside each planet/black-hole ring (smooth taper on the outer 20%), atmospheric drag near Earth/Halcyon, Symplectic Euler for rocket and meteoroids, circular station orbits (ω from the same gravity law), surface contact, tractor tether, ring penetration, diagnostics. Inputs: `pos, vel : ℝ[2]`, `angle, ang_vel, fuel : ℝ`, controls, `p_pos : ℝ[P,2]`, `p_mass, p_rad, p_grav_rad : ℝ[P]`, `b_pos : ℝ[B,2]`, `b_mass, b_grav_rad, b_kill_rad : ℝ[B]`, `m_pos, m_vel : ℝ[K,2]`, `s_theta : ℝ[S]` (+ station centres/masses/radii, atmosphere, tether). |
| `blackhole_dust.phyk` | `dust_step`: vectorised pull + tangential swirl + viscosity on `dust_pos, dust_vel : ℝ[D,2]` (D = 200 per hole); grains that cross the event horizon respawn on the outer rim. |
| `nav_oracle.phyk` | `oracle_step`: 36-step differentiable rollout with learnable controls `u : ℝ[36,2]`; `grad(plan_loss(u, …), u)` of goal-distance + clearance + fuel loss; `oracle_path` returns the polyline that is rendered. Imports `gravity_accel` from `world_step.phyk`, so the oracle plans with the exact game gravity. |

What is *not* physics and lives in Python on purpose: game rules (docking/refuel amounts, hull damage, landing
tolerances, outcomes), level data and initial conditions, meteoroid/dust respawn randomness (passed into Physika as
inputs), the oracle's goal selection and thread scheduling.

The wire format is documented in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Tests and checks

```sh
python scripts/compile_physika.py             # Physika type-check + AOT build
python -m pytest backend/tests -q             # headless simulation suite (uses the compiled Physika modules)
cd frontend && npm run typecheck && npm test && npm run build
```

`backend/tests/test_simulation.py` drives the headless `GameSim` through: Earth liftoff thresholds, gravity wells and
escape, black-hole infall and dust, station orbits/docking/refuel, landing tolerances, the Nav-Oracle (convergence and
tick latency with the solver thread running), protocol fields, haptics, and a scripted autopilot that flies the whole
mission within the fuel budget.

Dev helper: `python scripts/record_frames.py all` records real backend frames to `frontend/public/replay/*.json`;
open `http://localhost:5173/?replay=/replay/launch.json` to play a clip without the backend.

## Layout

```
physics/            world_step.phyk  blackhole_dust.phyk  nav_oracle.phyk
scripts/            compile_physika.py (AOT)  run_backend.sh  record_frames.py
backend/            server.py  sim.py  physics.py  oracle.py  inputs.py  haptics.py  world.py
                    compiled_physics/ (generated)  tests/
frontend/           Vite + TypeScript + Three.js client
docs/PROTOCOL.md    backend ⇄ frontend messages
```
