<p align="center">
  <img src="docs/assets/banner.png" alt="ROCKET ODYSSEY · Physika AOT physics engine" width="100%">
</p>

<p align="center">
  <img alt="Physika" src="https://img.shields.io/badge/physics-Physika-ffb020?style=flat-square&labelColor=0b1620">
  <img alt="PyTorch" src="https://img.shields.io/badge/compiled%20to-PyTorch-ee4c2c?style=flat-square&labelColor=0b1620">
  <img alt="Three.js" src="https://img.shields.io/badge/rendered%20with-Three.js-3de0ff?style=flat-square&labelColor=0b1620">
  <img alt="DualSense" src="https://img.shields.io/badge/DualSense-haptics-c88cff?style=flat-square&labelColor=0b1620">
</p>

<p align="center"><b>Lift off Earth. Bend your path through the gravity wells. Land on Halcyon.</b></p>

<table>
  <tr>
    <td width="33%"><img src="docs/assets/shot_menu.jpg" alt="Home menu"></td>
    <td width="33%"><img src="docs/assets/shot_liftoff.jpg" alt="Earth liftoff"></td>
    <td width="33%"><img src="docs/assets/shot_oracle.jpg" alt="Nav-Oracle arc"></td>
  </tr>
  <tr>
    <td width="33%"><img src="docs/assets/shot_blackhole.jpg" alt="Black hole"></td>
    <td width="33%"><img src="docs/assets/shot_math.jpg" alt="Physika Live Math HUD"></td>
    <td width="33%"><img src="docs/assets/shot_landing.jpg" alt="Precision landing"></td>
  </tr>
</table>

## What it is

Rocket Odyssey is a 2.5D space-flight game in three phases: liftoff from Earth, navigation through gravity wells, black holes and meteoroids, and a precision landing on Halcyon.

Every equation of motion is written in [Physika](https://github.com/deepforestsci/physika). It is compiled ahead of time to PyTorch, runs at 60 Hz in a Python backend, and is streamed to a Three.js frontend that only draws. Hold `L1` and the Nav-Oracle uses Physika's `grad` to differentiate an 18-second flight simulation and plot a fuel-efficient arc.

## Quick start

Requires Python 3.10+ (3.12 recommended), Node 20+ and Git.

```sh
git clone https://github.com/vsaravind01/rocket_odyssey.git && cd rocket_odyssey
git clone https://github.com/deepforestsci/physika.git .physika
git -C .physika checkout 75f210d849d2adecea4c96fb24bbe4284542fc8b

python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt -e ./.physika
(cd frontend && npm install)
python scripts/compile_physika.py        # type-check and compile the physics
```

Run it in two terminals, then open <http://localhost:5173>:

```sh
./scripts/run_backend.sh                 # backend, ws://localhost:8765/ws
cd frontend && npm run dev               # frontend
```

**Settings** has a **demo mode**, where holding `R1` / `F` refuels instantly, and a **full screen** switch for presenting. A DualSense is optional (on macOS, `brew install hidapi` first), and the keyboard always works.

## Controls

| | DualSense | Keyboard |
| --- | --- | --- |
| Throttle | `R2` | `W` / `↑` / `Space` |
| Steer | Left stick | `A` `D` / `←` `→` |
| Nav-Oracle (hold) | `L1` | `Shift` |
| Demo refuel (hold) | `R1` | `F` |
| Menu | `Options` | `Esc` |
| Map zoom · Math HUD · Restart | | `M` · `Tab` · `R` |

On a DualSense, R2 stiffens with gravity, rumble follows the thrust, and the lightbar is a gravity gauge that blinks red when fuel runs low.

## How it works

<p align="center">
  <img src="docs/assets/architecture.png" alt="Architecture: Physika build, Python backend, Three.js frontend" width="100%">
</p>

| Physika module | Simulates |
| --- | --- |
| [`world_step.phyk`](physics/world_step.phyk) | Gravity, drag, thrust and fuel, rotation, surface contact, station orbits and meteoroids. |
| [`blackhole_dust.phyk`](physics/blackhole_dust.phyk) | Dust spiralling into each black hole. |
| [`nav_oracle.phyk`](physics/nav_oracle.phyk) | A differentiable 36-step rollout, optimised with `grad`. |

Gravity is softened inverse-square, integrated with symplectic Euler at 1/60 s:

$$\mathbf a = \sum_j \frac{G M_j\,(\mathbf p_j - \mathbf r)}{\left(\lVert\mathbf p_j-\mathbf r\rVert^2 + \varepsilon^2\right)^{3/2}}$$

Game rules (docking, damage, landing limits) live in Python, and the wire format is in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Development

```sh
python -m pytest backend/tests -q                        # headless simulation tests
cd frontend && npm run typecheck && npm test             # frontend checks
cd frontend && node scripts/readme_assets.mjs            # re-render the README art
```
