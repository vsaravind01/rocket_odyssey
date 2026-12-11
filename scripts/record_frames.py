#!/usr/bin/env python3
"""Record real backend output (the compiled Physika simulation) for the frontend's `?replay=` dev mode.

    python scripts/record_frames.py launch            # -> frontend/public/replay/launch.json
    python scripts/record_frames.py all

Each file is a JSON array `[init, frame, frame, ...]` identical to what the WebSocket would send.
Scenarios start from scripted states (same helpers as the tests) so each clip shows one feature.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import world as W                      # noqa: E402
from backend.inputs import Controls                 # noqa: E402
from backend.physics import PhysikaWorld            # noqa: E402
from backend.sim import GameSim                     # noqa: E402
from backend.tests.autopilot import command, fly_mission, track   # noqa: E402

OUT = ROOT / "frontend" / "public" / "replay"


def place(sim, pos, vel=(0.0, 0.0), angle=0.0):
    sim.pos, sim.vel, sim.angle, sim.ang_vel = np.array(pos, float), np.array(vel, float), angle, 0.0
    sim.was_contact, sim.lifted_off = False, True


def clip_launch(sim, frames):
    for i in range(60 * 18):
        throttle = 0.25 if i < 120 else (0.3 + 0.7 * min(1.0, (i - 120) / 120))   # rumble on the pad, then full burn
        frames.append(sim.step(Controls(throttle=throttle, steer=0.0)))


def clip_dock(sim, frames):
    sim.cleared_atmo = True
    st = sim.last["stations"][0]
    place(sim, np.array(st["pos"]) + np.array([-90.0, 30.0]), np.array(st["vel"]) + np.array([4.0, -1.0]))
    for i in range(60 * 14):
        f = sim.last if not frames else frames[-1]
        rel = np.array(f["stations"][0]["pos"]) - np.array(f["rocket"]["pos"])
        v_des = np.array(f["stations"][0]["vel"]) + rel / max(np.hypot(*rel), 1) * min(np.hypot(*rel) / 4.0, 6.0)
        frames.append(sim.step(track(f, v_des, 1.0)))


def clip_blackhole(sim, frames):
    sim.cleared_atmo = True
    c = np.array(W.BLACK_HOLES[0].pos)
    place(sim, c + np.array([-520.0, 120.0]), (35.0, -4.0), angle=-math.pi / 2)
    for i in range(60 * 30):
        frames.append(sim.step(Controls(throttle=0.0, l1=(60 * 4 < i < 60 * 12))))
        if frames[-1]["outcome"] and i > 60 * 20:
            break


def clip_landing(sim, frames):
    sim.cleared_atmo = True
    up = sim._pad_normal_angle()
    n = np.array([math.cos(W.PAD_ANGLE), math.sin(W.PAD_ANGLE)])
    place(sim, sim._pad_pos() + n * 420.0, -n * 12.0, angle=up)
    sim.fuel = 55.0
    for _ in range(60 * 45):
        f = frames[-1] if frames else sim.step(Controls())
        pad, rel = sim._pad_pos(), np.array(f["rocket"]["pos"]) - sim._pad_pos()
        tang = np.array([n[1], -n[0]])
        h, x = float(rel @ n), float(rel @ tang)
        vt_des = float(np.clip(-0.35 * x, -12.0, 12.0)) if h > 12 else float(np.clip(-0.3 * x, -2.5, 2.5))
        vn_des = -float(np.clip(1.0 + 0.12 * h, 1.2, 14.0))
        v_des = n * vn_des + tang * vt_des
        frames.append(sim.step(track(f, v_des, 1.2)))
        if f["outcome"]:
            for _ in range(120):
                frames.append(sim.step(Controls()))
            break


def clip_mission(sim, frames):
    class Tap:                                       # record every 3rd frame of the autopilot flight
        n = 0

        def step(self, c):
            f = sim.step(c)
            self.n += 1
            if self.n % 3 == 0 or f["outcome"]:
                frames.append(f)
            return f

        def __getattr__(self, k):
            return getattr(sim, k)

    fly_mission(Tap(), 400.0)


SCENARIOS = {"launch": clip_launch, "dock": clip_dock, "blackhole": clip_blackhole,
             "landing": clip_landing, "mission": clip_mission}


def record(name: str, world: PhysikaWorld) -> Path:
    sim = GameSim(world, seed=4, use_oracle=name == "blackhole")
    sim._manage_meteoroids = (lambda *a, **k: None) if name in ("launch", "landing", "mission") else sim._manage_meteoroids
    frames: list = []
    SCENARIOS[name](sim, frames)
    sim.close()
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{name}.json"
    path.write_text(json.dumps([W.init_message(world.manifest)] + frames, separators=(",", ":"), ensure_ascii=False),
                    encoding="utf-8")
    print(f"recorded {len(frames)} frames -> {path.relative_to(ROOT)} ({path.stat().st_size / 1e6:.1f} MB)")
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("scenario", choices=[*SCENARIOS, "all"])
    args = ap.parse_args()
    world = PhysikaWorld()
    for name in (SCENARIOS if args.scenario == "all" else [args.scenario]):
        record(name, world)
    return 0


if __name__ == "__main__":
    sys.exit(main())
