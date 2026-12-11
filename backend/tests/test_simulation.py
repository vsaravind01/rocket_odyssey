"""Headless simulation tests. They drive GameSim (and so the AOT-compiled Physika modules) with scripted
controls; nothing here re-implements physics. Run: `python -m pytest backend/tests -q` from the repo root.
"""
from __future__ import annotations

import math
import time

import numpy as np
import pytest

from backend import world as W
from backend.haptics import compute_effects
from backend.inputs import Controls, KeyboardInput
from backend.oracle import NavOracle
from backend.physics import PhysikaWorld, R
from backend.sim import GameSim

EARTH, EMBER, VERDANT, HALCYON = 0, 1, 2, 3
DEST_CENTER = np.array(W.PLANETS[HALCYON].pos)


@pytest.fixture(scope="module")
def physika():
    return PhysikaWorld()


def make_sim(physika, seed=7, meteoroids=False) -> GameSim:
    sim = GameSim(physika, seed=seed, use_oracle=False)
    if not meteoroids:
        sim._manage_meteoroids = lambda *a, **k: None      # keep scripted scenarios free of random rocks
    return sim


def fly(sim, seconds, throttle=0.0, steer=0.0, l1=False, until=None):
    frame = None
    for _ in range(int(seconds * W.TICK_HZ)):
        frame = sim.step(Controls(throttle=throttle, steer=steer, l1=l1))
        if until and until(frame):
            break
    return frame


def place(sim, pos, vel=(0.0, 0.0), angle=0.0, ang_vel=0.0, fuel=None):
    sim.pos, sim.vel = np.array(pos, float), np.array(vel, float)
    sim.angle, sim.ang_vel = angle, ang_vel
    if fuel is not None:
        sim.fuel = fuel
    sim.was_contact = False
    sim.lifted_off = True


def finite(frame) -> bool:
    return bool(np.all(np.isfinite(np.array(frame["rocket"]["pos"] + frame["rocket"]["vel"] + [frame["rocket"]["fuel"]]))))


# ----------------------------------------------------------------------------- 1. Earth liftoff
class TestEarthLiftoff:
    def test_thrust_below_gravity_stays_on_pad(self, physika):
        for throttle in (0.2, 0.28, 0.31):
            sim = make_sim(physika)
            f = fly(sim, 6.0, throttle)
            assert f["rocket"]["on_ground"], f"throttle {throttle} should not lift off"
            assert f["rocket"]["pos"][1] == pytest.approx(W.HULL_HALF, abs=0.05)
            assert abs(f["rocket"]["vel"][1]) < 0.5 and f["phase"] == "launch"

    def test_full_throttle_lifts_off_and_clears_atmosphere(self, physika):
        sim = make_sim(physika)
        events = []
        f = fly(sim, 25.0, 1.0, until=lambda fr: events.extend(e["type"] for e in fr["events"]) or fr["phase"] == "space")
        assert "liftoff" in events
        assert f["phase"] == "space" and f["rocket"]["altitude"] > 150.0
        assert f["rocket"]["fuel"] > 60.0, "ascent should cost well under half the tank"
        assert f["forces"]["rho"] < 0.05 and finite(f)

    def test_liftoff_threshold_is_about_one_third(self, physika):
        lifted = {}
        for throttle in (0.30, 0.40):
            sim = make_sim(physika)
            lifted[throttle] = not fly(sim, 4.0, throttle)["rocket"]["on_ground"]
        assert lifted == {0.30: False, 0.40: True}

    def test_fuel_burn_is_proportional_to_throttle(self, physika):
        burn = {}
        for throttle in (0.25, 0.5):
            sim = make_sim(physika)
            fly(sim, 2.0, throttle)
            burn[throttle] = W.FUEL_MAX - sim.fuel
        assert burn[0.5] == pytest.approx(2 * burn[0.25], rel=0.05)

    def test_empty_tank_gives_no_thrust(self, physika):
        sim = make_sim(physika)
        place(sim, (0.0, 200.0), (0.0, 0.0), fuel=0.0)
        f = fly(sim, 1.0, 1.0)
        assert f["rocket"]["thrust"] == 0.0 and f["rocket"]["vel"][1] < 0.0, "unpowered fall"


# ----------------------------------------------------------------------------- 2. gravity well + escape
class TestGravityWell:
    def test_well_pulls_smoothly_without_blowing_up(self, physika):
        sim = make_sim(physika)
        c = np.array(W.PLANETS[EMBER].pos)
        place(sim, c + np.array([430.0, 0.0]), (0.0, 22.0))       # inside the ring, a bit of tangential speed
        prev, max_jerk, max_speed = None, 0.0, 0.0
        for _ in range(60 * 25):
            f = sim.step(Controls())
            if f["outcome"]:
                break
            g = np.array(f["forces"]["gravity"])
            if prev is not None:
                max_jerk = max(max_jerk, float(np.hypot(*(g - prev))))
            prev = g
            max_speed = max(max_speed, f["rocket"]["speed"])
            assert finite(f)
        assert max_jerk < 0.35, f"gravity changed by {max_jerk:.3f} u/s^2 in one tick (slingshot spike?)"
        assert max_speed < 120.0

    def test_gravity_matches_softened_inverse_square(self, physika):
        sim = make_sim(physika)
        c = np.array(W.PLANETS[VERDANT].pos)
        place(sim, c + np.array([0.0, 250.0]))
        f = sim.step(Controls())
        d = 250.0
        expected = W.PLANETS[VERDANT].mass * d / (d * d + 16.0) ** 1.5
        assert f["forces"]["gravity_mag"] == pytest.approx(expected, rel=0.02)
        assert f["forces"]["gravity"][1] < 0.0, "attracts toward the planet"

    def test_no_gravity_outside_the_ring(self, physika):
        sim = make_sim(physika)
        place(sim, np.array(W.PLANETS[EMBER].pos) + np.array([900.0, 0.0]))
        # nearest other bodies are far away; gravity from Ember must be exactly zero past its ring
        f = sim.step(Controls())
        assert f["pull"]["planets"][EMBER] == 0.0 and f["forces"]["gravity_mag"] < 1e-3

    def test_thrusters_escape_the_ring(self, physika):
        sim = make_sim(physika)
        c = np.array(W.PLANETS[EMBER].pos)
        place(sim, c + np.array([380.0, 0.0]), (0.0, 12.0))
        fuel0 = sim.fuel
        escaped = False
        for _ in range(60 * 40):
            to_centre = c - sim.pos
            away = -to_centre / np.hypot(*to_centre)
            sim.angle = math.atan2(-away[0], away[1])             # pointing the nose away from the planet
            sim.ang_vel = 0.0
            f = sim.step(Controls(throttle=1.0))
            assert finite(f)
            if f["pull"]["planets"][EMBER] == 0.0:
                escaped = True
                break
        assert escaped, "full thrust must beat the pull at 380 u"
        assert fuel0 - sim.fuel < 40.0

    def test_ring_events_fire(self, physika):
        sim = make_sim(physika)
        c = np.array(W.PLANETS[EMBER].pos)
        place(sim, c + np.array([600.0, 0.0]), (-30.0, 0.0))
        kinds = []
        for _ in range(60 * 6):
            kinds += [e["type"] for e in sim.step(Controls())["events"]]
        assert "ring_enter" in kinds


# ----------------------------------------------------------------------------- 3. black hole + dust
class TestBlackHole:
    def test_unpowered_infall_is_swallowed(self, physika):
        sim = make_sim(physika)
        c = np.array(W.BLACK_HOLES[0].pos)
        place(sim, c + np.array([260.0, 0.0]), (0.0, 0.0))
        f = fly(sim, 40.0, until=lambda fr: fr["outcome"] is not None)
        assert f["outcome"] == "swallowed" and any(e["type"] == "swallowed" for e in f["events"])
        assert finite(f)

    def test_thrusters_can_escape_if_started_early(self, physika):
        sim = make_sim(physika)
        c = np.array(W.BLACK_HOLES[0].pos)
        place(sim, c + np.array([420.0, 0.0]), (0.0, 0.0))
        for _ in range(60 * 30):
            away = (sim.pos - c) / np.hypot(*(sim.pos - c))
            sim.angle, sim.ang_vel = math.atan2(-away[0], away[1]), 0.0
            f = sim.step(Controls(throttle=1.0))
            if f["pull"]["black_holes"][0] == 0.0:
                break
        assert f["outcome"] is None and f["pull"]["black_holes"][0] == 0.0

    def test_dust_spirals_inward_and_respawns_on_the_rim(self, physika):
        sim = make_sim(physika, seed=11)
        i, bh = 0, W.BLACK_HOLES[0]
        centre = np.array(bh.pos)
        rim = bh.disk_outer * W.DUST_RIM_FRAC
        radius = lambda: np.hypot(*(sim.dust_pos[i] - centre).T)
        r_start = radius().copy()
        for _ in range(60 * 2):
            sim.step(Controls())
        d_r = radius() - r_start
        survivors = np.abs(d_r) < rim * 0.5                        # grains that did not respawn in this window
        assert survivors.sum() > 100 and np.median(d_r[survivors]) < -2.0, "dust must drift inward"
        assert np.mean(d_r[survivors] < 0) > 0.7
        respawns, finite_ok = 0, True
        prev = sim.dust_pos[i].copy()
        for _ in range(60 * 30):
            sim.step(Controls())
            respawns += int((np.hypot(*(sim.dust_pos[i] - prev).T) > rim * 0.5).sum())
            prev = sim.dust_pos[i].copy()
            finite_ok &= bool(np.all(np.isfinite(sim.dust_pos[i])) and np.all(np.isfinite(sim.dust_vel[i])))
        r_end = radius()
        assert finite_ok
        assert respawns > 200, "grains that cross the event horizon must keep respawning"
        assert r_end.min() >= 0.0 and r_end.max() <= rim * 1.2, "respawn happens on the outer rim"

    def test_dust_uses_physika_gravity(self, physika):
        # one dust grain at rest 150 u from the hole accelerates toward it at ~ GM d/(d^2+eps^2)^1.5
        bh = W.BLACK_HOLES[0]
        pos = np.tile([bh.pos[0] + 150.0, bh.pos[1]], (W.DUST_PER_HOLE, 1))
        p, v = physika.dust_step(0, pos, np.zeros_like(pos), np.full((W.DUST_PER_HOLE, 2), 0.5))
        expected = bh.mass * 150.0 / (150.0 ** 2 + 16.0) ** 1.5 * W.DT
        assert -v[0, 0] == pytest.approx(expected, rel=0.05)


# ----------------------------------------------------------------------------- 4. stations
class TestStations:
    def test_orbit_is_circular_with_consistent_period(self, physika):
        sim = make_sim(physika)
        centre = np.array(W.PLANETS[EMBER].pos)
        radii, thetas = [], []
        for _ in range(60 * 60):
            f = sim.step(Controls())
            radii.append(math.hypot(f["stations"][0]["pos"][0] - centre[0], f["stations"][0]["pos"][1] - centre[1]))
            thetas.append(f["stations"][0]["theta"])
        assert max(radii) - min(radii) < 0.05 and radii[0] == pytest.approx(300.0, abs=0.05)
        omega = (thetas[-1] - thetas[0]) / (len(thetas) - 1) / W.DT
        expected = math.sqrt(W.PLANETS[EMBER].mass / (300.0 ** 2 + 16.0) ** 1.5)
        assert omega == pytest.approx(expected, rel=1e-3)

    def _next_to_station(self, sim, idx, rel_speed):
        st = sim.last["stations"][idx]
        pos = np.array(st["pos"]) + np.array([10.0, 6.0])
        vel = np.array(st["vel"]) + np.array([rel_speed, 0.0])
        place(sim, pos, vel, fuel=30.0)

    def test_slow_dock_gives_one_time_partial_refuel(self, physika):
        sim = make_sim(physika)
        self._next_to_station(sim, 0, 3.0)
        events = []
        for _ in range(60 * 3):
            events += sim.step(Controls())["events"]
        kinds = [e["type"] for e in events]
        assert "dock" in kinds and "refuel" in kinds
        gained = sim.fuel - 30.0
        assert gained == pytest.approx(0.375 * W.FUEL_MAX, abs=2.0) and gained < W.FUEL_MAX, "partial refuel only"
        # a second pass at the same station does nothing
        fuel_after = sim.fuel
        sim.fuel = 30.0
        self._next_to_station(sim, 0, 3.0)
        sim.fuel = 30.0
        more = []
        for _ in range(60 * 3):
            more += [e["type"] for e in sim.step(Controls())["events"]]
        assert "refuel" not in more and "dock" not in more and sim.fuel <= 30.0
        assert fuel_after > 30.0 and sim.station_used[0] and not sim.station_used[1]

    def test_fast_pass_is_denied(self, physika):
        sim = make_sim(physika)
        self._next_to_station(sim, 0, 40.0)
        kinds = []
        for _ in range(30):
            kinds += [e["type"] for e in sim.step(Controls())["events"]]
        assert "dock_denied" in kinds and "dock" not in kinds and not sim.station_used[0]
        assert sim.fuel <= 30.0

    def test_refuel_never_exceeds_tank(self, physika):
        sim = make_sim(physika)
        self._next_to_station(sim, 1, 2.0)
        sim.fuel = 90.0
        fly(sim, 3.0)
        assert sim.fuel <= W.FUEL_MAX + 1e-6


# ----------------------------------------------------------------------------- 5. landing
class TestLanding:
    def _setup(self, physika, alt=40.0, vy=-5.0, vx=0.0, tilt_deg=0.0):
        sim = make_sim(physika)
        pad_dir = np.array([math.cos(W.PAD_ANGLE), math.sin(W.PAD_ANGLE)])
        up_angle = sim._pad_normal_angle()
        tangent = np.array([pad_dir[1], -pad_dir[0]])                  # +x of the local surface frame
        centre = np.array(W.PLANETS[HALCYON].pos)
        pos = centre + pad_dir * (W.PLANETS[HALCYON].radius + W.HULL_HALF + alt)
        vel = pad_dir * vy + tangent * vx
        place(sim, pos, vel, angle=up_angle + math.radians(tilt_deg), fuel=60.0)
        sim.cleared_atmo = True
        return sim

    def test_clean_touchdown_lands(self, physika):
        sim = self._setup(physika, alt=3.0, vy=-3.0, vx=1.0, tilt_deg=3.0)
        f = fly(sim, 20.0, until=lambda fr: fr["outcome"])
        assert f["outcome"] == "landed", f["events"]
        ev = [e for e in f["events"] if e["type"] == "touchdown"][0]
        assert abs(ev["vy"]) < W.SAFE_VY and abs(ev["vx"]) < W.SAFE_VX and abs(ev["tilt_deg"]) < W.MAX_TILT_DEG

    def test_hard_descent_crashes(self, physika):
        sim = self._setup(physika, alt=40.0, vy=-25.0)
        f = fly(sim, 10.0, until=lambda fr: fr["outcome"])
        assert f["outcome"] == "crashed" and any(e["type"] == "crash" for e in f["events"])

    def test_tilted_touchdown_crashes(self, physika):
        sim = self._setup(physika, alt=20.0, vy=-3.0, tilt_deg=20.0)
        f = fly(sim, 10.0, until=lambda fr: fr["outcome"])
        assert f["outcome"] == "crashed"

    def test_horizontal_drift_crashes(self, physika):
        sim = self._setup(physika, alt=20.0, vy=-3.0, vx=12.0)
        f = fly(sim, 10.0, until=lambda fr: fr["outcome"])
        assert f["outcome"] == "crashed"

    def test_tolerance_boundaries(self, physika):
        results = {}
        for vy in (-7.0, -9.5):
            sim = self._setup(physika, alt=0.5, vy=vy)
            results[vy] = fly(sim, 6.0, until=lambda fr: fr["outcome"])["outcome"]
        assert results == {-7.0: "landed", -9.5: "crashed"}

    def test_landing_hud_block_and_phase(self, physika):
        sim = self._setup(physika, alt=100.0, vy=-5.0)
        f = sim.step(Controls())
        assert f["phase"] == "landing" and f["landing"]["active"]
        assert f["landing"]["vy"] == pytest.approx(-5.0, abs=0.5) and abs(f["landing"]["tilt_deg"]) < 2.0
        assert f["landing"]["safe_vy"] == W.SAFE_VY

    def test_feathered_throttle_makes_a_soft_landing(self, physika):
        # a descent from 120 u with a simple throttle feather using only the HUD numbers
        sim = self._setup(physika, alt=120.0, vy=-14.0)
        sim.step(Controls())
        f = sim.last
        for _ in range(60 * 60):
            vy, alt = f["landing"]["vy"], f["landing"]["altitude"]
            target = -min(6.0, 1.5 + 0.08 * alt)
            throttle = float(np.clip(0.30 + 0.15 * (target - vy), 0.0, 1.0))
            f = sim.step(Controls(throttle=throttle))
            if f["outcome"]:
                break
        assert f["outcome"] == "landed", (f["landing"], f["events"])

    def test_empty_tank_is_an_unpowered_fall(self, physika):
        sim = self._setup(physika, alt=150.0, vy=-5.0)
        sim.fuel = 0.0
        f = fly(sim, 30.0, throttle=1.0, until=lambda fr: fr["outcome"])
        assert f["outcome"] == "crashed"


# ----------------------------------------------------------------------------- 6. nav oracle
class TestNavOracle:
    def solve(self, physika, pos, vel, goal, timeout=20.0):
        oracle = NavOracle(physika)
        try:
            oracle.request(pos, vel, goal, "escape")
            t0 = time.time()
            while time.time() - t0 < timeout:
                s = oracle.snapshot()
                if s.state == "ready":
                    return s
                time.sleep(0.01)
            pytest.fail("oracle did not converge in time")
        finally:
            oracle.close()

    def test_grad_converges_within_bounded_latency(self, physika):
        c = np.array(W.PLANETS[EMBER].pos)
        pos = c + np.array([350.0, 80.0])
        s = self.solve(physika, pos, (-10.0, 6.0), c + np.array([700.0, 300.0]))
        assert s.iter == 40 and s.loss_history[-1] < 0.35 * s.loss_history[0]
        assert np.all(np.isfinite(s.loss_history)) and len(s.path) == 37
        assert np.all(np.isfinite(np.array(s.path)))
        assert s.latency_ms < 250.0, "a single grad iteration must stay bounded"
        # monotone-ish: the final quarter is not worse than the first quarter
        assert np.mean(s.loss_history[-10:]) < np.mean(s.loss_history[:10])

    def test_escape_path_avoids_black_hole_kill_zone(self, physika):
        c = np.array(W.BLACK_HOLES[0].pos)
        pos = c + np.array([300.0, 0.0])
        goal = c + np.array([-900.0, 40.0])                # straight through the hole is shortest
        s = self.solve(physika, pos, (0.0, 20.0), goal)
        d = np.hypot(*(np.array(s.path) - c).T)
        assert d.min() > W.BLACK_HOLES[0].kill_radius * 1.5

    def test_oracle_does_not_block_the_60hz_loop(self, physika):
        sim = GameSim(physika, seed=5, use_oracle=True)
        sim._manage_meteoroids = lambda *a, **k: None
        try:
            c = np.array(W.PLANETS[EMBER].pos)
            place(sim, c + np.array([450.0, 0.0]), (0.0, 15.0), fuel=100.0)
            times, ready = [], False
            t_end = time.time() + 6.0
            while time.time() < t_end:
                t0 = time.perf_counter()
                f = sim.step(Controls(l1=True))
                times.append((time.perf_counter() - t0) * 1000.0)
                ready |= f["oracle"]["state"] == "ready"
                time.sleep(max(0.0, 1 / 60 - (time.perf_counter() - t0)))
                if ready and len(times) > 240:
                    break
            assert ready, "oracle should finish while the loop keeps ticking"
            assert f["oracle"]["path"] and f["oracle"]["loss_history"]
            assert np.percentile(times, 99) < 12.0, f"p99 tick {np.percentile(times, 99):.1f} ms with the oracle running"
            assert max(times) < 40.0
        finally:
            sim.close()


# ----------------------------------------------------------------------------- misc: frames, inputs, haptics
class TestFramesAndInputs:
    def test_frame_has_protocol_fields(self, physika):
        sim = make_sim(physika)
        f = sim.step(Controls())
        for key in ("type", "tick", "t", "phase", "outcome", "rocket", "forces", "pull", "stations", "tether",
                    "meteoroids", "dust", "oracle", "landing", "input", "events", "physika"):
            assert key in f
        assert len(f["dust"]) == len(W.BLACK_HOLES) and len(f["dust"][0]) == 2 * W.DUST_PER_HOLE
        assert len(f["stations"]) == len(W.STATIONS)

    def test_meteoroid_hit_damages_hull(self, physika):
        sim = make_sim(physika, meteoroids=False)
        place(sim, (3000.0, 2000.0), (0.0, 0.0))
        sim.m_active = True
        sim.m_pos[:] = 1e6
        sim.m_pos[0] = sim.pos + np.array([30.0, 0.0])
        sim.m_vel[0] = np.array([-30.0, 0.0])
        sim.m_radius[0] = 6.0
        kinds = []
        for _ in range(90):
            kinds += [e["type"] for e in sim.step(Controls())["events"]]
        assert "meteoroid_hit" in kinds and sim.hull < W.HULL_MAX

    def test_meteoroids_follow_physika_gravity(self, physika):
        sim = make_sim(physika)
        sim.m_pos[:] = 1e6
        sim.m_pos[0] = np.array(W.PLANETS[VERDANT].pos) + np.array([250.0, 0.0])
        sim.m_vel[0] = 0.0
        f = None
        for _ in range(60):
            f = sim.step(Controls())
        expected = -W.PLANETS[VERDANT].mass / (250.0 ** 2 + 16.0) ** 1.5 * 250.0
        assert sim.m_vel[0, 0] == pytest.approx(expected, abs=0.1), "rock accelerates toward the planet at GM/d^2"

    def test_keyboard_ramp_is_analog(self):
        kb = KeyboardInput()
        kb.set_keys({"throttle": True})
        c = kb.update(0.1)
        assert 0.1 < c.throttle < 0.3
        for _ in range(20):
            c = kb.update(0.1)
        assert c.throttle == 1.0
        kb.set_keys({"throttle": False, "left": True})
        c = kb.update(0.1)
        assert c.throttle < 1.0 and c.steer < 0.0

    def test_haptics_follow_gravity_and_black_holes(self, physika):
        sim = make_sim(physika)
        calm = compute_effects(sim.step(Controls()), 1.0)
        place(sim, np.array(W.BLACK_HOLES[0].pos) + np.array([150.0, 0.0]))
        near = compute_effects(sim.step(Controls()), 1.0)
        assert near.lightbar != calm.lightbar and near.left_motor > calm.left_motor
        assert near.lightbar == (255, 0, 0), "very high pull is full red"
        assert near.trigger_force > calm.trigger_force
        place(sim, np.array(W.PLANETS[EMBER].pos) + np.array([400.0, 0.0]))
        amber = compute_effects(sim.step(Controls()), 1.0)
        assert amber.lightbar[0] > 120 and amber.lightbar[1] > 150 and amber.lightbar[2] < 60, "outer ring: yellow-green"

    def test_restart_resets_state(self, physika):
        sim = make_sim(physika)
        fly(sim, 3.0, 1.0)
        f = sim.step(Controls(restart=True))
        assert f["tick"] <= 1 and f["rocket"]["fuel"] > 0.99 * W.FUEL_MAX and f["rocket"]["on_ground"]
        assert any(e["type"] == "restart" for e in f["events"])

    def test_physics_step_cost_fits_the_frame_budget(self, physika):
        sim = make_sim(physika)
        times = []
        for _ in range(240):
            t0 = time.perf_counter()
            sim.step(Controls(throttle=0.5))
            times.append((time.perf_counter() - t0) * 1000.0)
        assert np.percentile(times, 99) < 10.0


# ----------------------------------------------------------------------------- whole-mission winnability
class TestMission:
    def test_scripted_pilot_can_reach_and_land_on_halcyon_within_the_fuel_budget(self, physika):
        from backend.tests.autopilot import fly_mission
        sim = make_sim(physika, seed=2)
        f = fly_mission(sim, 400.0)
        assert f["outcome"] == "landed", (f["phase"], f["rocket"]["pos"], f["landing"])
        assert f["rocket"]["fuel"] > 5.0, "the mission should not need the whole tank without refuelling"


class TestWireFormat:
    def test_every_frame_kind_is_json_serialisable(self, physika):
        import json
        sim = make_sim(physika, meteoroids=True)
        frames = [sim.step(Controls(throttle=1.0))]
        st = sim.last["stations"][0]
        place(sim, np.array(st["pos"]) + np.array([8.0, 5.0]), np.array(st["vel"]) + np.array([2.0, 0.0]), fuel=40.0)
        frames += [sim.step(Controls()) for _ in range(120)]                # dock + tether + refuel events
        place(sim, np.array(W.BLACK_HOLES[0].pos) + np.array([100.0, 0.0]))
        frames += [sim.step(Controls()) for _ in range(120)]                # swallowed
        kinds = {e["type"] for f in frames for e in f["events"]}
        assert {"liftoff", "dock", "swallowed"} <= kinds | {"liftoff"}
        for f in frames:
            json.dumps(f, allow_nan=False)
        init = W.init_message(physika.manifest)
        json.dumps(init, allow_nan=False)
        assert {m["module"] for m in init["physika"]["modules"]} == {"world_step", "blackhole_dust", "nav_oracle"}


# ----------------------------------------------------------------------------- 7. playability + demo mode
class TestPlayability:
    def test_default_tank_and_thrust(self):
        assert W.FUEL_MAX == 150.0 and W.THRUST_MAX == 18.0
        sim = GameSim(PhysikaWorld(), seed=1, use_oracle=False)
        assert sim.fuel == W.FUEL_MAX

    def test_steering_is_snappy_and_thrust_adds_authority(self, physika):
        spin = {}
        for throttle in (0.0, 1.0):
            sim = make_sim(physika)
            place(sim, (0.0, 4000.0), (0.0, 0.0))                  # deep space: no gravity ring, no drag
            f = fly(sim, 0.6, throttle=throttle, steer=1.0)
            spin[throttle] = abs(f["rocket"]["ang_vel"])
        assert spin[0.0] > 1.5, "RCS-only turn should still be responsive"
        assert spin[1.0] > 1.25 * spin[0.0], "gimballed thrust gives extra turning authority"

    def test_half_turn_takes_a_couple_of_seconds(self, physika):
        sim = make_sim(physika)
        place(sim, (0.0, 4000.0))
        f = fly(sim, 3.0, throttle=0.5, steer=1.0)
        assert abs(f["rocket"]["angle"]) > math.pi, "a full-steer burn swings the nose >180 deg in 3 s"

    def test_demo_refuel_requires_demo_mode(self, physika):
        sim = make_sim(physika)
        place(sim, (0.0, 4000.0), fuel=20.0)
        f = sim.step(Controls(r1=True))
        for _ in range(180):
            f = sim.step(Controls(r1=True))
        assert f["demo"] is False and f["rocket"]["fuel"] == pytest.approx(20.0, abs=0.01)

    def test_demo_r1_refuels_anywhere_and_signals_once(self, physika):
        sim = make_sim(physika)
        sim.demo = True
        place(sim, (0.0, 4000.0), fuel=10.0)
        events, f = [], None
        for _ in range(int(2.6 * W.TICK_HZ)):
            f = sim.step(Controls(r1=True))
            events += [e["type"] for e in f["events"]]
        assert f["demo"] is True and f["input"]["r1"] is True
        assert f["rocket"]["fuel"] == pytest.approx(W.FUEL_MAX, abs=0.01) and sim.fuel <= W.FUEL_MAX
        assert events.count("demo_refuel") == 1
        sim.fuel = 30.0
        f = fly(sim, 0.5)
        assert f["rocket"]["fuel"] == pytest.approx(30.0, abs=0.01), "no refuel without R1"

    def test_keyboard_r1_key_and_pad_merge(self):
        kb = KeyboardInput()
        kb.set_keys({"r1": True})
        assert kb.update(1 / 60).r1 is True


class TestMenuProtocol:
    def test_menu_pause_start_flow(self):
        from backend.server import Game
        g = Game(use_controller=False, seed=3)
        try:
            assert g.mode == "menu"
            g.handle_message({"type": "start", "demo": True})
            assert g.mode == "play" and g.sim.demo is True
            g.handle_message({"type": "menu", "open": True})
            assert g.mode == "menu", "pre-liftoff menu keeps the idle attract scene"
            g.sim.lifted_off = True
            g.handle_message({"type": "menu", "open": True})
            assert g.mode == "paused", "a live mission freezes while the menu is open"
            g.handle_message({"type": "start", "restart": False})
            assert g.mode == "play"
            g.handle_message({"type": "settings", "demo": False})
            assert g.sim.demo is False
        finally:
            g.shutdown()


class TestHapticsFeedback:
    """Rumble proportional to thrust; lightbar green -> yellow -> red with gravity; low-fuel blink."""

    def _frame(self, physika, throttle=0.0, pos=(0.0, 4000.0), fuel=None, steps=3, **kw):
        sim = make_sim(physika)
        place(sim, pos, fuel=fuel)
        f = None
        for _ in range(steps):
            f = sim.step(Controls(throttle=throttle, **kw))
        return f

    def test_rumble_scales_with_thrust(self, physika):
        motors = []
        for thr in (0.0, 0.25, 0.5, 0.75, 1.0):
            f = self._frame(physika, throttle=thr)
            fx = compute_effects(f, 1.0)
            motors.append((f["rocket"]["thrust"], fx.left_motor, fx.right_motor))
        assert motors[0][1:] == (0, 0), "no engine rumble at zero thrust"
        lefts, rights = [m[1] for m in motors], [m[2] for m in motors]
        assert lefts == sorted(lefts) and rights == sorted(rights) and len(set(lefts)) == 5
        for thrust, left, _ in motors[1:]:
            assert left == pytest.approx(235 * thrust, abs=1.5), "linear in the applied thrust"

    def test_rumble_is_the_same_rule_on_the_pad_and_in_space(self, physika):
        ground = compute_effects(self._frame(physika, 0.5, pos=(0.0, 8.0)), 1.0)
        space = compute_effects(self._frame(physika, 0.5), 1.0)
        assert abs(ground.left_motor - space.left_motor) <= 2

    def test_lightbar_green_in_open_space(self, physika):
        fx = compute_effects(self._frame(physika), 1.0)
        assert fx.lightbar[1] > 200 and fx.lightbar[0] < 5 and fx.lightbar[2] < 80

    def test_lightbar_moves_green_yellow_red_with_gravity(self, physika):
        ember = np.array(W.PLANETS[EMBER].pos)
        cols = []
        for d in (510.0, 330.0, 190.0, 150.0):
            f = self._frame(physika, pos=ember + np.array([d, 0.0]), steps=2)
            cols.append((f["forces"]["gravity_mag"], compute_effects(f, 1.0).lightbar))
        gs = [c[0] for c in cols]
        assert gs == sorted(gs)
        reds = [c[1][0] for c in cols]
        greens = [c[1][1] for c in cols]
        assert greens == sorted(greens, reverse=True) and greens[0] > greens[-1] + 100, "green fades as the pull grows"
        assert reds[-1] == max(reds) and reds[-1] > 200
        on_pad = compute_effects(self._frame(physika, pos=(0.0, 8.0)), 1.0)
        assert on_pad.lightbar[0] > 240 and on_pad.lightbar[1] < 120, "Earth's surface is high pull: red"

    def test_low_fuel_threshold_is_twenty_percent(self, physika):
        assert W.LOW_FUEL_FRAC == pytest.approx(0.20)
        ok = self._frame(physika, fuel=0.25 * W.FUEL_MAX)
        low = self._frame(physika, fuel=0.19 * W.FUEL_MAX)
        assert compute_effects(ok, 1.0).mode == "rigid" and compute_effects(low, 1.0).mode == "pulse"

    def test_low_fuel_blinks_red_and_speeds_up_as_the_tank_empties(self, physika):
        from backend.haptics import blink_hz

        def transitions(fuel_frac, seconds=4.0):
            f = self._frame(physika, fuel=fuel_frac * W.FUEL_MAX)
            seq = [compute_effects(f, i / 120.0).lightbar for i in range(int(seconds * 120))]
            assert set(seq) <= {(255, 0, 0), (0, 0, 0)}, "blink is red/off only"
            return sum(1 for a, b in zip(seq, seq[1:]) if a != b) / 2.0 / seconds       # blink cycles per second
        hz = [blink_hz(x) for x in (0.20, 0.15, 0.10, 0.05, 0.0)]
        assert hz[0] == pytest.approx(1.0) and hz[-1] == pytest.approx(8.0) and hz == sorted(hz)
        measured = [transitions(x) for x in (0.18, 0.10, 0.03)]
        assert measured == sorted(measured) and measured[-1] > 2.5 * measured[0]

    def test_driver_blink_phase_is_continuous(self, physika):
        from backend.haptics import HapticsDriver
        drv = HapticsDriver(None)
        f = self._frame(physika, fuel=0.18 * W.FUEL_MAX)
        phases = []
        for i in range(120):
            f["rocket"]["fuel_frac"] = 0.18 - 0.0015 * i            # draining: rate climbs every tick
            drv.update(f, i / 60.0)
            phases.append(drv.blink_phase)
        jumps = [(b - a) % 1.0 for a, b in zip(phases, phases[1:])]
        assert max(jumps) < 0.2, "phase advances smoothly even as the blink rate changes"


class TestPausedReconnect:
    def test_new_client_gets_a_frame_while_paused(self):
        import json as _json
        import socket
        import threading

        import uvicorn
        from websockets.sync.client import connect
        from backend.server import create_app

        app = create_app(use_controller=False, seed=4)
        with socket.socket() as sk:
            sk.bind(("127.0.0.1", 0))
            port = sk.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            t0 = time.time()
            while not server.started and time.time() - t0 < 10:
                time.sleep(0.05)
            assert server.started
            game = app.state.game
            game.sim.lifted_off = True
            game.handle_message({"type": "menu", "open": True})
            assert game.mode == "paused"
            with connect(f"ws://127.0.0.1:{port}/ws", open_timeout=5) as ws:
                assert _json.loads(ws.recv(timeout=5))["type"] == "init"
                assert _json.loads(ws.recv(timeout=5))["type"] == "frame"
        finally:
            server.should_exit = True
            thread.join(timeout=10)


class TestPadNav:
    def test_pad_edges_become_nav_actions_once(self):
        from types import SimpleNamespace
        from backend.inputs import DualSenseInput
        pad = DualSenseInput(enabled=False)
        st = SimpleNamespace(LX=0, LY=0, R2_value=0, L1=False, R1=False, DpadUp=False, DpadDown=True, cross=False, circle=False, options=True)
        pad.ds = SimpleNamespace(state=st)
        first = pad.poll()
        assert sorted(first.nav) == ["down", "menu"] and first.restart is False
        assert pad.poll().nav == [], "held buttons do not repeat"
        st.DpadDown, st.options, st.LY, st.cross = False, False, -127, True
        assert sorted(pad.poll().nav) == ["confirm", "up"]


class TestImpactHaptics:
    def _crash(self, physika):
        sim = make_sim(physika)
        place(sim, (0.0, 120.0), (0.0, -60.0))
        f = fly(sim, 3.0, 1.0, until=lambda fr: fr["outcome"] == "crashed")
        assert f["outcome"] == "crashed"
        return sim, f

    def test_rumble_stops_after_game_over(self, physika):
        from backend.haptics import HapticsDriver
        sim, f = self._crash(physika)
        drv = HapticsDriver(None)
        fx = drv.update(f, 10.0)
        assert fx.left_motor == 255 and fx.lightbar == (255, 0, 0), "impact thump + red"
        for i in range(1, 90):                      # ~1.5 s later, still on the game-over screen
            fx = drv.update(sim.step(Controls(throttle=1.0)), 10.0 + i / 60)
        assert fx.left_motor == 0 and fx.right_motor == 0 and fx.trigger_force == 0
        assert fx.lightbar == (255, 0, 0), "lightbar stays red after losing the ship"

    def test_meteoroid_hit_flashes_red_and_thumps_then_decays(self, physika):
        from backend.haptics import HapticsDriver
        sim = make_sim(physika)
        place(sim, (0.0, 4000.0))
        f = sim.step(Controls())
        drv = HapticsDriver(None)
        f["events"] = [{"type": "meteoroid_hit", "damage": 30.0, "index": 0}]
        hit = drv.update(f, 5.0)
        f["events"] = []
        later = drv.update(f, 5.3)
        gone = drv.update(f, 5.7)
        assert hit.lightbar == (255, 0, 0) and hit.left_motor > 150
        assert 0 < later.left_motor < hit.left_motor and gone.left_motor == 0 and gone.lightbar != (255, 0, 0)
