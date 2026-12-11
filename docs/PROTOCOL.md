# Rocket Odyssey — wire protocol (backend ⇄ frontend)

Transport: WebSocket `ws://localhost:8765/ws`, UTF-8 JSON text messages. The backend runs the
Physika simulation at a fixed 60 Hz and sends one `frame` per tick. The frontend is a pure renderer:
it must never integrate motion, gravity, thrust, fuel, drag or orbits. Everything it draws comes from
`init` (static scene) and `frame` (live state). Cosmetic-only animation (shader time, star twinkle,
smoke puff lifetimes, camera easing, particle sprites spawned from backend positions/velocities) is fine.

## Coordinates and units
* World units `u`, +x right, +y up, 2D plane (the renderer adds the "2.5D" depth).
* `angle` is radians, CCW from +y. Nose direction = `(-sin(angle), cos(angle))`. angle 0 = nose up.
* Times in seconds, speeds in u/s, accelerations in u/s².
* Numbers in frames are rounded to ~3 decimals.

## Server → client

### `init` (sent on connect and after every restart)
```jsonc
{
  "type": "init",
  "tick_hz": 60,
  "world": {
    "earth_id": "earth",
    "destination_id": "halcyon",
    "planets": [{
      "id": "earth", "name": "Earth", "kind": "earth",      // kind: earth|gas|rock|ice|destination
      "pos": [0, -300], "radius": 300, "grav_radius": 700, "mass": 540000, // mass = G*M (u^3/s^2)
      "atmosphere": { "thickness": 110, "scale_height": 28 },             // thickness 0 = airless
      "palette": { "base": "#2a6fb0", "accent": "#5bbf72", "rim": "#7fd0ff" },
      "spin": 0.02                                                         // rad/s cosmetic axial spin
    }],
    "black_holes": [{
      "id": "maw", "name": "Maw", "pos": [3600, -300],
      "kill_radius": 45, "grav_radius": 700, "mass": 300000,
      "disk_inner": 60, "disk_outer": 320
    }],
    "stations": [{
      "id": "alpha", "name": "Alpha Station", "parent_id": "ember",
      "orbit_radius": 300, "dock_radius": 42, "safe_rel_speed": 15, "refuel_frac": 0.375
    }],
    "launch":  { "pad_pos": [0, 0], "tower_offset": [-26, 0], "tower_height": 70 },
    "destination": {
      "planet_id": "halcyon", "pad_angle": 2.356, "pad_half_width": 26,
      "safe_vx": 6, "safe_vy": 8, "max_tilt_deg": 12, "approach_radius": 700
    },
    "rocket": { "length": 16, "radius": 5.4, "fuel_max": 150, "hull_max": 100, "thrust_max": 18 },
    "meteoroid_count": 14, "meteoroid_radius": [3, 7],
    "dust": { "per_hole": 200 }
  },
  "physika": {                       // static description of what Physika modules are running
    "modules": [
      { "file": "physics/world_step.phyk",     "functions": [{ "name": "world_step", "signature": "…", "shapes": ["pos : ℝ[2]", "vel : ℝ[2]"] }] },
      { "file": "physics/blackhole_dust.phyk", "functions": [] },
      { "file": "physics/nav_oracle.phyk",     "functions": [] }
    ]
  }
}
```
Arrays of bodies keep the order in `init`; per-body arrays in `frame` use the same order.
Planet `kind: "destination"` is the landing target (`destination_id`). Station `parent_id` references a planet.

### `frame` (60 Hz)
```jsonc
{
  "type": "frame", "tick": 1234, "t": 20.566,
  "phase": "launch",   // launch | space | landing | landed | crashed | swallowed | destroyed
  "outcome": null,     // null while playing; "landed" | "crashed" | "swallowed" | "destroyed" (meteoroid) once over
  "rocket": {
    "pos": [x, y], "vel": [vx, vy], "angle": 0.0, "ang_vel": 0.0, "speed": 0.0,
    "fuel": 100.0, "fuel_frac": 1.0, "hull": 100.0, "hull_frac": 1.0,
    "thrust": 0.0,           // applied throttle 0..1 (0 when out of fuel)
    "steer": 0.0,            // applied steer -1..1 (+1 = clockwise / nose right)
    "on_ground": true, "ground_planet": 0,   // planet index or -1
    "altitude": 0.0,         // height above the nearest planet's surface
    "nearest": { "kind": "planet", "index": 0, "dist": 300.0 }   // kind planet|black_hole, dist from centre
  },
  "forces": {
    "gravity": [ax, ay], "gravity_mag": 6.0,     // net gravitational acceleration on rocket
    "drag": [ax, ay], "drag_mag": 0.0,
    "thrust_accel": 0.0, "burn_rate": 0.0,        // fuel units / s
    "rho": 1.0                                    // 0..1 normalised atmospheric density at the rocket
  },
  "pull": { "planets": [0.0, …], "black_holes": [0.0, …] },  // 0 outside ring → 1 at surface/kill radius
  "stations": [{
    "pos": [x, y], "vel": [vx, vy], "theta": 0.3,
    "dist": 120.0, "rel_speed": 20.0, "in_dock_zone": false, "used": false
  }],
  "tether": null,   // or { "station": 0, "progress": 0..1 } while a refuel tether is locked (≈1.5 s)
  "meteoroids": [[x, y, vx, vy, radius, spin_phase], …],
  "dust": [[x0, y0, x1, y1, …], …],    // one flat array per black hole, per_hole particles each
  "oracle": {
    "state": "idle",         // idle | running | ready
    "mode": "escape",        // escape | slingshot
    "iter": 0, "loss": 0.0, "loss_history": [..], "latency_ms": 0.0,
    "path": [[x, y], …],     // recommended trajectory polyline (empty unless running/ready)
    "goal": [x, y], "fuel_cost": 0.0
  },
  "landing": {
    "active": false, "planet": 5,           // planet index when within destination.approach_radius
    "altitude": 0.0,
    "vx": 0.0,  "vy": 0.0,                  // surface-relative horizontal drift / vertical speed (vy<0 = descending)
    "tilt_deg": 0.0,                        // rocket tilt vs local up
    "safe_vx": 6, "safe_vy": 8, "max_tilt_deg": 12,
    "aligned": false, "speed_ok": false,
    "pad": { "pos": [x, y], "normal_angle": 0.0, "dist": 0.0 }   // pad world position, outward normal angle (rad, CCW from +y), distance rocket→pad
  },
  "input": { "device": "keyboard", "connected": false, "throttle": 0.0, "steer": 0.0, "l1": false, "r1": false },
  "demo": false,                        // settings: demo mode on (R1 / F refuels instantly)
  "events": [ { "type": "liftoff" } ],  // one-shot, see below
  "physika": {
    "step_ms": 0.7,                      // wall time of the last world_step call
    "net_force": [fx, fy],               // = forces.gravity (per unit mass)
    "tensors": [ { "name": "pos", "shape": "ℝ[2]", "value": [x, y] }, … ],
    "oracle_shape": "u : ℝ[36, 2]",
    "oracle_loss_history": [..]
  }
}
```

#### Event types (`frame.events[]`)
`liftoff`, `ring_enter {kind, index}`, `ring_exit {kind, index}`, `dock {station}` (tether locked),
`refuel {station, amount}` (partial refuel granted), `dock_denied {station, rel_speed}`,
`meteoroid_hit {damage, index}`, `touchdown {vx, vy, tilt_deg}` (clean landing → outcome `landed`),
`crash {planet, vx, vy, tilt_deg}`, `swallowed {index}`, `destroyed {}`, `low_fuel`, `out_of_fuel`,
`oracle_ready {loss}`, `demo_refuel` (demo mode: R1 pressed, once per press; no toast), `restart`.

Pad menu actions (server → client, only when a DualSense is connected): `{"type":"pad","action":"up|down|confirm|back|menu"}`
(D-pad / L stick Y, ✕, ○, Options). The frontend feeds them to the menu; they do nothing while it is closed except `menu`, which opens it.

## Client → server
```jsonc
{ "type": "keys", "keys": { "throttle": true, "left": false, "right": false, "l1": false, "r1": false } }  // send on change (and ~4 Hz keep-alive)
{ "type": "restart" }
{ "type": "hello" }                                                                           // optional; server answers with init
{ "type": "settings", "demo": true }       // demo mode on/off (sent on connect and whenever the setting changes)
{ "type": "menu", "open": true }           // home/pause menu opened: a mission in progress freezes, otherwise an idle scene runs
{ "type": "start", "demo": true, "restart": true }   // PLAY (restart: true) or RESUME (restart: false); leaves the menu
```
The backend boots in the idle **menu** mode (neutral controls; frames keep flowing so the scene animates) and runs the
mission only after `start`. While a launched mission is paused the backend stops sending frames.
Key mapping (frontend side, raw booleans only — the backend ramps analog values):
`throttle` = W / ArrowUp / Space, `left` = A / ArrowLeft, `right` = D / ArrowRight, `l1` = Shift (Nav-Oracle),
`F` = `r1` (demo-mode instant refuel; DualSense R1 does the same), `M` toggles the nav-map zoom and `Esc` opens the menu (both local),
`R` sends `restart`, `Tab` toggles the Physika Live Math HUD locally (preventDefault; no message).
If a DualSense is connected the backend ignores keyboard input and reports `input.device = "dualsense"`.

## Reference world (authoritative values arrive in `init`)
| id | kind | pos | radius | grav_radius | notes |
|---|---|---|---|---|---|
| earth | earth | (0,-300) | 300 | 700 | launch pad at (0,0), atmosphere 110 thick |
| ember | gas | (1800,500) | 140 | 520 | station alpha orbits at 300 |
| verdant | ice | (4300,700) | 100 | 400 | station beta orbits at 230 |
| halcyon | destination | (6800,300) | 180 | 600 | atmosphere 60 thick, pad at angle 2.356 rad |
| maw | black hole | (3600,-300) | kill 45 | 700 | |
| void | black hole | (5400,-700) | kill 35 | 450 | |
