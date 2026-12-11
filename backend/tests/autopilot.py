"""A scripted pilot used only by the tests: it flies the whole mission through the public `GameSim.step`
interface, using the same HUD numbers a player sees. It proves the level is winnable inside the fuel budget."""
from __future__ import annotations

import math

import numpy as np

from backend import world as W
from backend.inputs import Controls

T_MAX = W.THRUST_MAX


def wrap(a: float) -> float:
    return math.atan2(math.sin(a), math.cos(a))


def command(frame: dict, a_cmd: np.ndarray) -> Controls:
    """Point the nose along a_cmd (with a PD stick) and set throttle to its magnitude."""
    r = frame["rocket"]
    mag = float(np.hypot(*a_cmd))
    want = math.atan2(-a_cmd[0], a_cmd[1]) if mag > 1e-6 else r["angle"]
    err = wrap(want - r["angle"])
    steer = float(np.clip(-(3.0 * err - 1.6 * r["ang_vel"]), -1.0, 1.0))
    throttle = float(np.clip(mag / T_MAX, 0.0, 1.0)) * (1.0 if abs(err) < 0.35 else 0.0)
    return Controls(throttle=throttle, steer=steer)


def track(frame: dict, v_des: np.ndarray, gain: float = 0.8) -> Controls:
    r, g = frame["rocket"], np.array(frame["forces"]["gravity"])
    a_cmd = gain * (v_des - np.array(r["vel"])) - g
    return command(frame, a_cmd)


def fly_mission(sim, max_seconds: float = 400.0, log=None):
    pad_pos = sim._pad_pos()
    normal = np.array([math.cos(W.PAD_ANGLE), math.sin(W.PAD_ANGLE)])
    tangent = np.array([normal[1], -normal[0]])
    waypoints = [np.array(p) for p in ((60.0, 900.0), (1200.0, 1500.0), (3000.0, 1500.0),
                                       tuple(pad_pos + normal * 450.0))]
    cruise = 75.0
    f = sim.step(Controls())
    leg = 0
    for tick in range(int(max_seconds * W.TICK_HZ)):
        r = f["rocket"]
        pos, vel = np.array(r["pos"]), np.array(r["vel"])
        if f["outcome"]:
            break
        if f["landing"]["active"] and leg >= len(waypoints):
            rel = pos - pad_pos
            h, x = float(rel @ normal), float(rel @ tangent)
            vn, vt = float(vel @ normal), float(vel @ tangent)
            vt_des = float(np.clip(-0.35 * x, -12.0, 12.0)) if h > 12 else float(np.clip(-0.3 * x, -2.5, 2.5))
            vn_des = -float(np.clip(1.0 + 0.12 * h, 1.2, 14.0))
            if h > 40 and abs(x) > 60:
                vn_des = max(vn_des, -6.0)
            v_des = normal * vn_des + tangent * vt_des
            ctl = track(f, v_des, 1.2)
        else:
            target = waypoints[min(leg, len(waypoints) - 1)]
            to = target - pos
            dist = float(np.hypot(*to))
            if leg < len(waypoints) - 1 and dist < 250.0:
                leg += 1
            elif leg == len(waypoints) - 1 and dist < 120.0:
                leg += 1
            speed = cruise if leg == 0 else cruise
            if leg >= len(waypoints) - 1:
                speed = float(np.clip(dist / 8.0, 10.0, cruise))
            v_des = to / max(dist, 1e-6) * (speed if leg > 0 else 55.0)
            ctl = track(f, v_des, 0.6)
            if leg == 0 and r["altitude"] < 150.0:
                ctl = command(f, np.array([0.0, T_MAX]))
        f = sim.step(ctl)
        if log is not None and tick % 300 == 0:
            log(tick / 60.0, f)
    return f
