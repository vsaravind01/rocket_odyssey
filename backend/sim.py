"""Headless game simulation: Physika physics + game rules + frame construction.

All motion (rocket, meteoroids, station orbits, black-hole dust) is integrated by the AOT-compiled
Physika modules via `PhysikaWorld`. This module only owns *game rules* (docking, refuel, hull damage,
landing tolerances, phases/outcomes), level state (what is spawned where) and the JSON frame format
of docs/PROTOCOL.md. It has no networking or hardware dependencies, so tests drive it directly.
"""
from __future__ import annotations

import math
import time
from typing import Optional

import numpy as np

from . import world as W
from .inputs import Controls
from .oracle import NavOracle
from .physics import R, PhysikaWorld

CLEARED_ATMOSPHERE_ALT = 150.0
RING_ON, RING_OFF = 0.02, 0.01
TETHER_SECONDS = 1.5
TETHER_K = 1.6
TETHER_STANDOFF = 24.0
METEOR_SPAWN = (500.0, 1000.0)
METEOR_DESPAWN = 1200.0
METEOR_SPEED = (18.0, 42.0)
HIT_COOLDOWN_S = 0.6
CRASH_SPEED_OFF_DEST = 14.0          # outside the destination, hitting a planet faster than this destroys the ship
CRASH_TILT_OFF_DEST_DEG = 40.0
ORACLE_REFRESH_S = 2.5
FAR_PARK = 1.0e6
DEMO_REFUEL_RATE = 0.5               # fraction of a full tank per second while R1 is held in demo mode


def _unit(v: np.ndarray) -> np.ndarray:
    n = float(np.hypot(v[0], v[1]))
    return v / n if n > 1e-9 else np.array([0.0, 1.0])


class GameSim:
    def __init__(self, physika: Optional[PhysikaWorld] = None, seed: int | None = None,
                 oracle: Optional[NavOracle] = None, use_oracle: bool = True):
        self.w = physika or PhysikaWorld()
        self.seed = seed
        self.oracle = oracle if oracle is not None else (NavOracle(self.w) if use_oracle else None)
        self.demo = False                    # settings: demo mode enables the R1 instant refuel
        self.dest = W.planet_index(W.DESTINATION_ID)
        self.earth = W.planet_index(W.EARTH_ID)
        self.reset()

    # ------------------------------------------------------------------ lifecycle
    def reset(self) -> None:
        self.rng = np.random.default_rng(self.seed)
        a = self.w.arrays
        self.tick = 0
        self.t = 0.0
        earth = a.p_pos[self.earth]
        self.pos = np.array([earth[0], earth[1] + W.PLANETS[self.earth].radius + W.HULL_HALF])
        self.vel = np.zeros(2)
        self.angle = 0.0
        self.ang_vel = 0.0
        self.fuel = W.FUEL_MAX
        self.hull = W.HULL_MAX
        self.thrust = 0.0
        self.steer = 0.0
        self.outcome: str | None = None
        self.cleared_atmo = False
        self.lifted_off = False
        self.low_fuel_flag = False
        self.out_of_fuel_flag = False
        self.demo_refuelling = False
        self.was_contact = True
        self.ring_state: dict[tuple[str, int], bool] = {("planet", self.earth): True}
        self.last_pulls = (np.zeros(self.w.P), np.zeros(self.w.B))
        self.s_theta = a.s_theta0.copy()
        self.st_pos = np.zeros((self.w.S, 2))
        self.st_vel = np.zeros((self.w.S, 2))
        self.station_used = [False] * self.w.S
        self.in_dock_zone = [False] * self.w.S
        self.denied_flag = [False] * self.w.S
        self.tether: dict | None = None
        self.m_active = False
        self.m_pos = np.full((self.w.K, 2), FAR_PARK)
        self.m_vel = np.zeros((self.w.K, 2))
        self.m_radius = self.rng.uniform(*W.METEOROID_RADIUS, size=self.w.K)
        self.m_spin = self.rng.uniform(0, 2 * math.pi, size=self.w.K)
        self.hit_cooldown = 0.0
        self.dust_pos, self.dust_vel = [], []
        for i in range(self.w.B):
            p, v = self.w.dust_init(i, self.rng.random((W.DUST_PER_HOLE, 2)))
            self.dust_pos.append(p)
            self.dust_vel.append(v)
        self.last: dict = {}
        self.step_ms = 0.0
        self.oracle_active_since: float | None = None
        self.oracle_requested_t = -1e9
        self.pending_events: list[dict] = []
        if self.oracle is not None:
            self.oracle.clear()
        # prime station state/diagnostics so the first frame is complete
        self._advance(Controls(), prime=True)
        self.pending_events = [{"type": "restart"}]
        self.tick = 0
        self.t = 0.0

    def close(self) -> None:
        if self.oracle is not None:
            self.oracle.close()

    # ------------------------------------------------------------------ meteoroids (level state)
    def _spawn_meteoroid(self, i: int) -> None:
        phi = self.rng.uniform(0, 2 * math.pi)
        dist = self.rng.uniform(*METEOR_SPAWN)
        spawn = self.pos + dist * np.array([math.cos(phi), math.sin(phi)])
        lead = self.rng.uniform(-200.0, 200.0, size=2)
        speed = self.rng.uniform(*METEOR_SPEED)
        self.m_pos[i] = spawn
        self.m_vel[i] = _unit(self.pos + lead - spawn) * speed

    def _manage_meteoroids(self, inside: np.ndarray, landing_active: bool) -> None:
        want = self.cleared_atmo and not landing_active and self.outcome is None
        if not want:
            if self.m_active:
                self.m_pos[:] = FAR_PARK
                self.m_vel[:] = 0.0
                self.m_active = False
            return
        if not self.m_active:
            for i in range(self.w.K):
                self._spawn_meteoroid(i)
            self.m_active = True
            return
        dist = np.hypot(*(self.m_pos - self.pos).T)
        for i in range(self.w.K):
            if inside[i] > 0.5 or dist[i] > METEOR_DESPAWN:
                self._spawn_meteoroid(i)

    # ------------------------------------------------------------------ core tick
    def step(self, controls: Controls) -> dict:
        if controls.restart:
            self.reset()
        return self._advance(controls)

    def _advance(self, controls: Controls, prime: bool = False) -> dict:
        w = self.w
        dt = W.DT
        events = self.pending_events
        self.pending_events = []
        frozen = self.outcome in ("crashed", "destroyed", "swallowed")
        throttle = 0.0 if (self.outcome is not None or prime) else float(np.clip(controls.throttle, 0.0, 1.0))
        steer = 0.0 if (self.outcome is not None or prime) else float(np.clip(controls.steer, -1.0, 1.0))

        # Tether (docking) bookkeeping: target the station on the previous tick's orbit.
        tether_pos = tether_vel = None
        tether_k = 0.0
        refuel_gain = 0.0
        if self.tether is not None and self.outcome is None:
            s = self.tether["station"]
            tether_pos = self.st_pos[s] + self.tether["offset"]
            tether_vel = self.st_vel[s]
            tether_k = TETHER_K
            self.tether["progress"] = min(1.0, self.tether["progress"] + dt / TETHER_SECONDS)
            refuel_gain = min(self.tether["amount"] * dt / TETHER_SECONDS,
                              self.tether["amount"] - self.tether.get("granted", 0.0))
            self.tether["granted"] = self.tether.get("granted", 0.0) + refuel_gain

        # Demo mode: holding R1 tops the tank up at any time (a game-rule top-up, not physics).
        if self.demo and controls.r1 and self.outcome is None and not prime and self.fuel < W.FUEL_MAX:
            refuel_gain += DEMO_REFUEL_RATE * W.FUEL_MAX * dt
            if not self.demo_refuelling:
                events.append({"type": "demo_refuel"})
            self.demo_refuelling = True
        else:
            self.demo_refuelling = False

        t0 = time.perf_counter()
        out = w.world_step(self.pos, self.vel, self.angle, self.ang_vel, self.fuel, throttle, steer,
                           self.m_pos, self.m_vel, self.s_theta, tether_pos, tether_vel, tether_k)
        self.step_ms = (time.perf_counter() - t0) * 1000.0
        r = out["rocket"]

        # stations and meteoroids always advance; the rocket is frozen after a destructive outcome
        self.s_theta = out["st_theta"]
        self.st_pos, self.st_vel = out["st_pos"], out["st_vel"]
        self.m_pos, self.m_vel = out["m_pos"].copy(), out["m_vel"].copy()
        if not frozen and not prime:
            self.pos = r[[R["x"], R["y"]]].copy()
            self.vel = r[[R["vx"], R["vy"]]].copy()
            self.angle = float(r[R["angle"]])
            self.ang_vel = float(r[R["ang_vel"]])
            self.fuel = float(r[R["fuel"]])
        elif prime:
            self.fuel = float(r[R["fuel"]])
        if refuel_gain:
            self.fuel = min(W.FUEL_MAX, self.fuel + refuel_gain)
        self.thrust = float(r[R["thrust"]]) if not frozen else 0.0
        self.steer = steer

        # black-hole dust (Physika blackhole_dust.phyk), every tick
        for i in range(w.B):
            self.dust_pos[i], self.dust_vel[i] = w.dust_step(i, self.dust_pos[i], self.dust_vel[i],
                                                             self.rng.random((W.DUST_PER_HOLE, 2)))

        if not prime and self.outcome is None:
            self._rules(r, out, controls, events)
        landing_active = self._landing_active()
        if not prime:
            self._manage_meteoroids(out["m_inside"], landing_active)
            self._oracle_control(controls, r)
            self.tick += 1
            self.t += dt
            self.hit_cooldown = max(0.0, self.hit_cooldown - dt)
        frame = self._build_frame(r, out, controls, events, landing_active)
        self.last = frame
        return frame

    # ------------------------------------------------------------------ game rules
    def _landing_active(self) -> bool:
        if self.outcome is not None:
            return False
        d = float(np.hypot(*(self.pos - self.w.arrays.p_pos[self.dest])))
        return d < W.APPROACH_RADIUS

    def _end(self, outcome: str, events: list, ev: dict) -> None:
        self.outcome = outcome
        self.tether = None
        events.append(ev)

    def _rules(self, r: np.ndarray, out: dict, controls: Controls, events: list) -> None:
        a = self.w.arrays
        near = int(round(r[R["near_planet"]]))
        altitude = float(r[R["altitude"]])
        contact = r[R["contact"]] > 0.5
        v_rad, v_tan = float(r[R["v_radial"]]), float(r[R["v_tangent"]])
        tilt_deg = math.degrees(float(r[R["tilt"]]))

        # ---- fuel flags
        frac = self.fuel / W.FUEL_MAX
        if frac < W.LOW_FUEL_FRAC and not self.low_fuel_flag:
            self.low_fuel_flag = True
            events.append({"type": "low_fuel"})
        if frac > W.LOW_FUEL_FRAC + 0.02:
            self.low_fuel_flag = False
        if self.fuel <= 0.0 and not self.out_of_fuel_flag:
            self.out_of_fuel_flag = True
            events.append({"type": "out_of_fuel"})
        if self.fuel > 0.5:
            self.out_of_fuel_flag = False

        # ---- liftoff / atmosphere
        if self.was_contact and not contact and near == self.earth and not self.lifted_off and altitude > 1.0:
            self.lifted_off = True
            events.append({"type": "liftoff"})
        self.was_contact = bool(contact)
        if near == self.earth and altitude > CLEARED_ATMOSPHERE_ALT:
            self.cleared_atmo = True

        # ---- gravity rings
        for kind, arr in (("planet", out["pull_p"]), ("black_hole", out["pull_b"])):
            for i, pull in enumerate(arr):
                key = (kind, i)
                on = self.ring_state.get(key, False)
                if not on and pull > RING_ON:
                    self.ring_state[key] = True
                    events.append({"type": "ring_enter", "kind": kind, "index": i})
                elif on and pull < RING_OFF:
                    self.ring_state[key] = False
                    events.append({"type": "ring_exit", "kind": kind, "index": i})

        # ---- black hole
        if r[R["bh_ratio"]] < 1.0:
            self._end("swallowed", events, {"type": "swallowed", "index": int(round(r[R["near_bh"]]))})
            return

        # ---- surface contact: landing or crash
        if contact:
            if near == self.dest:
                ok = (abs(tilt_deg) < W.MAX_TILT_DEG and abs(v_rad) < W.SAFE_VY and abs(v_tan) < W.SAFE_VX)
                detail = {"planet": near, "vx": round(v_tan, 2), "vy": round(v_rad, 2), "tilt_deg": round(tilt_deg, 2)}
                if ok:
                    pad = self._pad_pos()
                    self._end("landed", events, {"type": "touchdown", **detail,
                                                 "on_pad": bool(np.hypot(*(self.pos - pad)) < 2 * W.PAD_HALF_WIDTH)})
                else:
                    self._end("crashed", events, {"type": "crash", **detail})
                return
            if (abs(v_rad) > CRASH_SPEED_OFF_DEST or abs(v_tan) > CRASH_SPEED_OFF_DEST
                    or abs(tilt_deg) > CRASH_TILT_OFF_DEST_DEG):
                self._end("crashed", events, {"type": "crash", "planet": near, "vx": round(v_tan, 2),
                                              "vy": round(v_rad, 2), "tilt_deg": round(tilt_deg, 2)})
                return

        # ---- meteoroid collision
        if self.m_active and self.hit_cooldown <= 0.0:
            mi = int(round(r[R["near_met"]]))
            if r[R["met_dist"]] < self.m_radius[mi] + W.ROCKET_RADIUS:
                damage = float(np.clip(r[R["met_rel"]] * 0.8, 5.0, 60.0))
                self.hull = max(0.0, self.hull - damage)
                self.hit_cooldown = HIT_COOLDOWN_S
                events.append({"type": "meteoroid_hit", "damage": round(damage, 1), "index": mi})
                self._spawn_meteoroid(mi)
                if self.hull <= 0.0:
                    self._end("destroyed", events, {"type": "destroyed"})
                    return

        # ---- docking / tether / partial refuel (one-time per station)
        self._docking(r, events)

    def _docking(self, r: np.ndarray, events: list) -> None:
        if self.tether is not None:
            if self.tether["progress"] >= 1.0:
                events.append({"type": "refuel", "station": self.tether["station"],
                               "amount": round(self.tether["amount"], 1)})
                self.tether = None
            return
        si = int(round(r[R["near_station"]]))
        dist, rel = float(r[R["station_dist"]]), float(r[R["station_rel"]])
        spec = W.STATIONS[si]
        for j in range(self.w.S):
            if j != si:
                self.in_dock_zone[j] = False
                self.denied_flag[j] = False
        inside = dist < spec.dock_radius
        self.in_dock_zone[si] = inside
        if not inside:
            self.denied_flag[si] = False
            return
        if self.station_used[si]:
            return
        if rel < spec.safe_rel_speed:
            self.station_used[si] = True
            amount = min(spec.refuel_frac * W.FUEL_MAX, W.FUEL_MAX - self.fuel)
            offset = _unit(self.pos - self.st_pos[si]) * TETHER_STANDOFF
            self.tether = {"station": si, "progress": 0.0, "amount": amount, "offset": offset}
            events.append({"type": "dock", "station": si})
        elif not self.denied_flag[si]:
            self.denied_flag[si] = True
            events.append({"type": "dock_denied", "station": si, "rel_speed": round(rel, 1)})

    # ------------------------------------------------------------------ geometry helpers (level data)
    def _pad_pos(self) -> np.ndarray:
        c = self.w.arrays.p_pos[self.dest]
        rad = W.PLANETS[self.dest].radius
        return c + rad * np.array([math.cos(W.PAD_ANGLE), math.sin(W.PAD_ANGLE)])

    def _pad_normal_angle(self) -> float:
        return math.atan2(-math.cos(W.PAD_ANGLE), math.sin(W.PAD_ANGLE))

    # ------------------------------------------------------------------ oracle control (L1)
    def _oracle_goal(self, r: np.ndarray, out: dict) -> tuple[np.ndarray, str]:
        a = self.w.arrays
        pulls = [(float(v), "planet", i) for i, v in enumerate(out["pull_p"])] + \
                [(float(v), "black_hole", i) for i, v in enumerate(out["pull_b"])]
        pull, kind, idx = max(pulls)
        dest_c = a.p_pos[self.dest]
        if pull > 0.0:
            centre = a.p_pos[idx] if kind == "planet" else a.b_pos[idx]
            ring = a.p_grav_rad[idx] if kind == "planet" else a.b_grav_rad[idx]
            away = _unit(self.pos - centre)
            to_dest = _unit(dest_c - centre)
            direction = _unit(0.5 * away + 0.5 * to_dest)
            return centre + direction * ring * 1.3, "escape"
        to = dest_c - self.pos
        dist = float(np.hypot(*to))
        stop = W.PLANETS[self.dest].radius + 150.0
        reach = max(0.0, min(dist - stop, 1600.0))
        return self.pos + _unit(to) * reach, "slingshot"

    def _oracle_control(self, controls: Controls, r: np.ndarray) -> None:
        if self.oracle is None:
            return
        now = self.t
        if not controls.l1 or self.outcome is not None:
            if self.oracle_active_since is not None:
                self.oracle_active_since = None
                self.oracle.clear()
            return
        if self.oracle_active_since is None or now - self.oracle_requested_t > ORACLE_REFRESH_S:
            self.oracle_active_since = self.oracle_active_since or now
            self.oracle_requested_t = now
            a = self.w.arrays
            # recompute pulls cheaply from the last Physika output for goal selection
            out = {"pull_p": self.last_pulls[0], "pull_b": self.last_pulls[1]}
            goal, mode = self._oracle_goal(r, out)
            self.oracle.request(self.pos, self.vel, goal, mode)

    # ------------------------------------------------------------------ frame
    def _build_frame(self, r: np.ndarray, out: dict, controls: Controls, events: list, landing_active: bool) -> dict:
        self.last_pulls = (out["pull_p"], out["pull_b"])
        a = self.w.arrays
        near = int(round(r[R["near_planet"]]))
        altitude = float(r[R["altitude"]])
        contact = bool(r[R["contact"]] > 0.5)
        centre_dist = altitude + float(a.p_rad[near])
        bh_dist = float(r[R["bh_ratio"]]) * float(a.b_kill_rad[int(round(r[R["near_bh"]]))])
        if bh_dist < centre_dist:
            nearest = {"kind": "black_hole", "index": int(round(r[R["near_bh"]])), "dist": round(bh_dist, 2)}
        else:
            nearest = {"kind": "planet", "index": near, "dist": round(centre_dist, 2)}

        speed = float(np.hypot(*self.vel))
        if self.outcome is not None:
            phase = self.outcome
        elif landing_active:
            phase = "landing"
        elif self.cleared_atmo:
            phase = "space"
        else:
            phase = "launch"

        r3 = lambda x: round(float(x), 3)
        frame = {
            "type": "frame", "tick": self.tick, "t": round(self.t, 3), "phase": phase, "outcome": self.outcome,
            "rocket": {
                "pos": [r3(self.pos[0]), r3(self.pos[1])], "vel": [r3(self.vel[0]), r3(self.vel[1])],
                "angle": r3(self.angle), "ang_vel": r3(self.ang_vel), "speed": r3(speed),
                "fuel": round(self.fuel, 2), "fuel_frac": r3(self.fuel / W.FUEL_MAX),
                "hull": round(self.hull, 1), "hull_frac": r3(self.hull / W.HULL_MAX),
                "thrust": r3(self.thrust), "steer": r3(self.steer),
                "on_ground": contact, "ground_planet": near if contact else -1,
                "altitude": round(altitude, 2), "nearest": nearest,
            },
            "forces": {
                "gravity": [r3(r[R["gx"]]), r3(r[R["gy"]])],
                "gravity_mag": r3(math.hypot(r[R["gx"]], r[R["gy"]])),
                "drag": [r3(r[R["dragx"]]), r3(r[R["dragy"]])],
                "drag_mag": r3(math.hypot(r[R["dragx"]], r[R["dragy"]])),
                "thrust_accel": r3(r[R["thrust_accel"]]), "burn_rate": r3(r[R["burn"]]),
                "rho": r3(min(1.0, r[R["rho"]])),
            },
            "pull": {"planets": [r3(v) for v in out["pull_p"]], "black_holes": [r3(v) for v in out["pull_b"]]},
            "stations": [{
                "pos": [round(float(self.st_pos[i, 0]), 2), round(float(self.st_pos[i, 1]), 2)],
                "vel": [round(float(self.st_vel[i, 0]), 2), round(float(self.st_vel[i, 1]), 2)],
                "theta": round(float(self.s_theta[i]), 4),
                "dist": round(float(np.hypot(*(self.st_pos[i] - self.pos))), 2),
                "rel_speed": round(float(np.hypot(*(self.st_vel[i] - self.vel))), 2),
                "in_dock_zone": bool(self.in_dock_zone[i]), "used": bool(self.station_used[i]),
            } for i in range(self.w.S)],
            "tether": ({"station": self.tether["station"], "progress": r3(self.tether["progress"])}
                       if self.tether else None),
            "meteoroids": ([[round(float(self.m_pos[i, 0]), 1), round(float(self.m_pos[i, 1]), 1),
                             round(float(self.m_vel[i, 0]), 1), round(float(self.m_vel[i, 1]), 1),
                             round(float(self.m_radius[i]), 1), round(float(self.m_spin[i] + self.t * (1.0 + i % 3)), 2)]
                            for i in range(self.w.K)] if self.m_active else []),
            "dust": [np.round(self.dust_pos[i], 1).reshape(-1).tolist() for i in range(self.w.B)],
            "oracle": self._oracle_frame(),
            "landing": self._landing_frame(r, landing_active, near),
            "input": {"device": controls.device, "connected": controls.connected,
                      "throttle": r3(controls.throttle), "steer": r3(controls.steer), "l1": bool(controls.l1),
                      "r1": bool(controls.r1)},
            "demo": bool(self.demo),
            "events": events,
        }
        frame["physika"] = self._physika_frame(frame)
        return frame

    def _oracle_frame(self) -> dict:
        if self.oracle is None:
            return {"state": "idle", "mode": "escape", "iter": 0, "loss": 0.0, "loss_history": [],
                    "latency_ms": 0.0, "path": [], "goal": [0.0, 0.0], "fuel_cost": 0.0}
        s = self.oracle.snapshot()
        return {"state": s.state, "mode": s.mode, "iter": s.iter, "loss": round(s.loss, 5),
                "loss_history": [round(x, 5) for x in s.loss_history], "latency_ms": round(s.latency_ms, 2),
                "path": s.path, "goal": [round(g, 1) for g in s.goal], "fuel_cost": round(s.fuel_cost, 2)}

    def _landing_frame(self, r: np.ndarray, active: bool, near: int) -> dict:
        v_tan, v_rad = float(r[R["v_tangent"]]), float(r[R["v_radial"]])
        tilt_deg = math.degrees(float(r[R["tilt"]]))
        pad = self._pad_pos()
        speed_ok = abs(v_rad) < W.SAFE_VY and abs(v_tan) < W.SAFE_VX
        return {
            "active": bool(active), "planet": self.dest,
            "altitude": round(float(r[R["altitude"]]), 2) if near == self.dest else
            round(float(np.hypot(*(self.pos - self.w.arrays.p_pos[self.dest])) - W.PLANETS[self.dest].radius), 2),
            "vx": round(v_tan, 2), "vy": round(v_rad, 2), "tilt_deg": round(tilt_deg, 2),
            "safe_vx": W.SAFE_VX, "safe_vy": W.SAFE_VY, "max_tilt_deg": W.MAX_TILT_DEG,
            "aligned": bool(abs(tilt_deg) < W.MAX_TILT_DEG), "speed_ok": bool(speed_ok),
            "pad": {"pos": [round(float(pad[0]), 2), round(float(pad[1]), 2)],
                    "normal_angle": round(self._pad_normal_angle(), 4),
                    "dist": round(float(np.hypot(*(self.pos - pad))), 2)},
        }

    def _physika_frame(self, frame: dict) -> dict:
        p = frame["rocket"]
        o = self.oracle.snapshot() if self.oracle is not None else None
        tensors = [
            {"name": "pos", "shape": "ℝ[2]", "value": p["pos"]},
            {"name": "vel", "shape": "ℝ[2]", "value": p["vel"]},
            {"name": "angle", "shape": "ℝ", "value": p["angle"]},
            {"name": "ang_vel", "shape": "ℝ", "value": p["ang_vel"]},
            {"name": "fuel", "shape": "ℝ", "value": p["fuel"]},
            {"name": "thrust_in", "shape": "ℝ", "value": frame["input"]["throttle"]},
            {"name": "p_pos", "shape": f"ℝ[{self.w.P}, 2]", "value": None},
            {"name": "b_pos", "shape": f"ℝ[{self.w.B}, 2]", "value": None},
            {"name": "m_pos", "shape": f"ℝ[{self.w.K}, 2]", "value": None},
            {"name": "s_theta", "shape": f"ℝ[{self.w.S}]", "value": [round(float(x), 3) for x in self.s_theta]},
            {"name": "dust_pos", "shape": f"ℝ[{W.DUST_PER_HOLE}, 2] × {self.w.B}", "value": None},
        ]
        return {"step_ms": round(self.step_ms, 3), "net_force": frame["forces"]["gravity"], "tensors": tensors,
                "oracle_shape": "u : ℝ[36, 2]",
                "oracle_loss_history": [round(x, 5) for x in o.loss_history] if o else []}
