"""Bridge to the Physika-compiled modules (backend/compiled_physics/*.py).

No physics is computed here: this layer converts numpy state to tensors, calls the AOT-compiled
Physika functions and unpacks their flat outputs. Run `python scripts/compile_physika.py` first.
"""
from __future__ import annotations

import importlib
import json
from pathlib import Path

import numpy as np
import torch

from . import world as W

torch.set_default_dtype(torch.float64)
COMPILED = Path(__file__).resolve().parent / "compiled_physics"

# Layout of the first 32 entries of world_step's packed output (see physics/world_step.phyk).
R = dict(x=0, y=1, vx=2, vy=3, angle=4, ang_vel=5, fuel=6, gx=7, gy=8, dragx=9, dragy=10, rho=11,
         thrust=12, burn=13, near_planet=14, altitude=15, contact=16, v_radial=17, v_tangent=18,
         tilt=19, up_angle=20, near_bh=21, bh_ratio=22, near_met=23, met_dist=24, met_rel=25,
         near_station=26, station_dist=27, station_rel=28, thrust_accel=29, speed=30)
ROCKET_LEN = 32


class StaleBuildError(RuntimeError):
    pass


def load_module(name: str):
    path = COMPILED / f"{name}.py"
    if not path.exists():
        raise StaleBuildError("Compiled physics missing: run `python scripts/compile_physika.py`.")
    return importlib.import_module(f"backend.compiled_physics.{name}")


def load_manifest() -> dict:
    path = COMPILED / "manifest.json"
    if not path.exists():
        raise StaleBuildError("Compiled physics missing: run `python scripts/compile_physika.py`.")
    return json.loads(path.read_text(encoding="utf-8"))


def _t(a) -> torch.Tensor:
    return torch.as_tensor(np.asarray(a, dtype=np.float64))


class PhysikaWorld:
    """Holds the static tensors and wraps world_step / blackhole_dust / nav_oracle."""

    def __init__(self):
        self.manifest = load_manifest()
        self.ws = load_module("world_step")
        self.dust = load_module("blackhole_dust")
        self.oracle = load_module("nav_oracle")
        a = W.WorldArrays()
        self.arrays = a
        self.P, self.B, self.S, self.K = len(a.p_rad), len(a.b_kill_rad), len(a.s_orbit_r), W.METEOROID_COUNT
        # static tensors
        self.p_pos, self.p_mass, self.p_rad = _t(a.p_pos), _t(a.p_mass), _t(a.p_rad)
        self.p_grav_rad, self.p_atm_rho, self.p_atm_h = _t(a.p_grav_rad), _t(a.p_atm_rho), _t(a.p_atm_h)
        self.b_pos, self.b_mass = _t(a.b_pos), _t(a.b_mass)
        self.b_grav_rad, self.b_kill_rad = _t(a.b_grav_rad), _t(a.b_kill_rad)
        self.s_center, self.s_parent_mass, self.s_orbit_r = _t(a.s_center), _t(a.s_parent_mass), _t(a.s_orbit_r)
        self.zero2 = _t([0.0, 0.0])

    # ------------------------------------------------------------------ world_step
    def world_step(self, pos, vel, angle, ang_vel, fuel, thrust_in, steer_in, m_pos, m_vel, s_theta,
                   tether_pos=None, tether_vel=None, tether_k=0.0) -> dict:
        out = self.ws.world_step(
            _t(pos), _t(vel), _t(angle), _t(ang_vel), _t(fuel), _t(thrust_in), _t(steer_in),
            self.p_pos, self.p_mass, self.p_rad, self.p_grav_rad, self.p_atm_rho, self.p_atm_h,
            self.b_pos, self.b_mass, self.b_grav_rad, self.b_kill_rad,
            _t(m_pos), _t(m_vel), _t(s_theta), self.s_center, self.s_parent_mass, self.s_orbit_r,
            self.zero2 if tether_pos is None else _t(tether_pos),
            self.zero2 if tether_vel is None else _t(tether_vel), _t(tether_k)).detach().numpy()
        P, B, S, K = self.P, self.B, self.S, self.K
        o = ROCKET_LEN
        res = {"rocket": out[:ROCKET_LEN]}
        res["pull_p"] = out[o:o + P]; o += P
        res["pull_b"] = out[o:o + B]; o += B
        st = out[o:o + 5 * S].reshape(5, S); o += 5 * S
        mt = out[o:o + 5 * K].reshape(5, K)
        res["st_pos"] = st[0:2].T.copy(); res["st_vel"] = st[2:4].T.copy(); res["st_theta"] = st[4].copy()
        res["m_pos"] = mt[0:2].T.copy(); res["m_vel"] = mt[2:4].T.copy(); res["m_inside"] = mt[4].copy()
        return res

    # ------------------------------------------------------------------ blackhole_dust
    def dust_init(self, bh_index: int, rnd: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        b = W.BLACK_HOLES[bh_index]
        out = self.dust.dust_init(self.b_pos[bh_index], self.b_mass[bh_index], _t(b.kill_radius),
                                  _t(b.disk_outer * W.DUST_RIM_FRAC), _t(rnd)).detach().numpy()
        return out[0:2].T.copy(), out[2:4].T.copy()

    def dust_step(self, bh_index: int, dpos: np.ndarray, dvel: np.ndarray, rnd: np.ndarray):
        b = W.BLACK_HOLES[bh_index]
        out = self.dust.dust_step(_t(dpos), _t(dvel), self.b_pos[bh_index], self.b_mass[bh_index],
                                  _t(b.kill_radius), _t(b.disk_outer * W.DUST_RIM_FRAC), _t(rnd)).detach().numpy()
        return out[0:2].T.copy(), out[2:4].T.copy()
