"""Static world definition (level data) for Rocket Odyssey.

Level data only: body positions, masses, palettes and the tuning constants that the Physika
modules receive as tensors. Nothing here integrates motion; all physics lives in physics/*.phyk.
Masses are G*M in u^3/s^2 (G = 1 in the Physika modules).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

TICK_HZ = 60
DT = 1.0 / TICK_HZ


@dataclass(frozen=True)
class Planet:
    id: str
    name: str
    kind: str                      # earth | gas | rock | ice | destination
    pos: tuple[float, float]
    radius: float
    grav_radius: float
    mass: float                    # G*M
    atm_thickness: float = 0.0
    atm_scale_height: float = 1.0
    atm_rho: float = 0.0           # normalised surface density fed to Physika (0 = airless)
    palette: dict = field(default_factory=dict)
    spin: float = 0.02


@dataclass(frozen=True)
class BlackHole:
    id: str
    name: str
    pos: tuple[float, float]
    kill_radius: float
    grav_radius: float
    mass: float
    disk_inner: float
    disk_outer: float


@dataclass(frozen=True)
class Station:
    id: str
    name: str
    parent_id: str
    orbit_radius: float
    theta0: float
    dock_radius: float = 42.0
    safe_rel_speed: float = 15.0
    refuel_frac: float = 0.375


PLANETS = (
    Planet("earth", "Earth", "earth", (0.0, -300.0), 300.0, 700.0, 540000.0,
           atm_thickness=110.0, atm_scale_height=28.0, atm_rho=1.0,
           palette={"base": "#2a6fb0", "accent": "#5bbf72", "rim": "#7fd0ff"}, spin=0.01),
    Planet("ember", "Ember", "gas", (1800.0, 500.0), 140.0, 520.0, 150920.0,
           palette={"base": "#c9622d", "accent": "#f2b05e", "rim": "#ffb36b"}, spin=0.05),
    Planet("verdant", "Verdant", "ice", (4300.0, 700.0), 100.0, 400.0, 49000.0,
           palette={"base": "#4aa6a0", "accent": "#d7f3ee", "rim": "#9ff3e8"}, spin=0.03),
    Planet("halcyon", "Halcyon", "destination", (6800.0, 300.0), 180.0, 600.0, 204120.0,
           atm_thickness=60.0, atm_scale_height=18.0, atm_rho=0.6,
           palette={"base": "#7d6aa8", "accent": "#e6c27a", "rim": "#c7a8ff"}, spin=0.02),
)

BLACK_HOLES = (
    BlackHole("maw", "Maw", (3600.0, -300.0), 45.0, 700.0, 300000.0, 60.0, 320.0),
    BlackHole("void", "Void", (5400.0, -700.0), 35.0, 450.0, 200000.0, 48.0, 240.0),
)

STATIONS = (
    Station("alpha", "Alpha Station", "ember", 300.0, math.pi),
    Station("beta", "Beta Station", "verdant", 230.0, 0.6),
)

DESTINATION_ID = "halcyon"
EARTH_ID = "earth"
PAD_ANGLE = 2.356194490192345        # direction from planet centre to the landing pad (135 deg)
PAD_HALF_WIDTH = 26.0
SAFE_VX = 6.0
SAFE_VY = 8.0
MAX_TILT_DEG = 12.0
APPROACH_RADIUS = 700.0

ROCKET_LENGTH = 16.0
ROCKET_RADIUS = 5.4
FUEL_MAX = 150.0
HULL_MAX = 100.0
THRUST_MAX = 18.0
HULL_HALF = 8.0                      # mirrors hull_half in world_step.phyk (contact offset)
LOW_FUEL_FRAC = 0.20

METEOROID_COUNT = 14
METEOROID_RADIUS = (3.0, 7.0)
DUST_PER_HOLE = 200
DUST_RIM_FRAC = 0.6                  # dust respawn rim as a fraction of the visual disk_outer


def planet_index(pid: str) -> int:
    return [p.id for p in PLANETS].index(pid)


class WorldArrays:
    """Numpy views of the static level data, in the layouts the Physika modules expect."""

    def __init__(self):
        self.p_pos = np.array([p.pos for p in PLANETS], dtype=np.float64)
        self.p_mass = np.array([p.mass for p in PLANETS])
        self.p_rad = np.array([p.radius for p in PLANETS])
        self.p_grav_rad = np.array([p.grav_radius for p in PLANETS])
        self.p_atm_rho = np.array([p.atm_rho for p in PLANETS])
        self.p_atm_h = np.array([max(p.atm_scale_height, 1.0) for p in PLANETS])
        self.b_pos = np.array([b.pos for b in BLACK_HOLES], dtype=np.float64)
        self.b_mass = np.array([b.mass for b in BLACK_HOLES])
        self.b_grav_rad = np.array([b.grav_radius for b in BLACK_HOLES])
        self.b_kill_rad = np.array([b.kill_radius for b in BLACK_HOLES])
        parents = [planet_index(s.parent_id) for s in STATIONS]
        self.s_center = self.p_pos[parents]
        self.s_parent_mass = self.p_mass[parents]
        self.s_orbit_r = np.array([s.orbit_radius for s in STATIONS])
        self.s_theta0 = np.array([s.theta0 for s in STATIONS])


def init_message(physika_manifest: dict | None = None) -> dict:
    """The one-time `init` message described in docs/PROTOCOL.md."""
    dest = planet_index(DESTINATION_ID)
    return {
        "type": "init",
        "tick_hz": TICK_HZ,
        "world": {
            "earth_id": EARTH_ID,
            "destination_id": DESTINATION_ID,
            "planets": [{
                "id": p.id, "name": p.name, "kind": p.kind, "pos": list(p.pos), "radius": p.radius,
                "grav_radius": p.grav_radius, "mass": p.mass,
                "atmosphere": {"thickness": p.atm_thickness, "scale_height": p.atm_scale_height},
                "palette": p.palette, "spin": p.spin} for p in PLANETS],
            "black_holes": [{
                "id": b.id, "name": b.name, "pos": list(b.pos), "kill_radius": b.kill_radius,
                "grav_radius": b.grav_radius, "mass": b.mass,
                "disk_inner": b.disk_inner, "disk_outer": b.disk_outer} for b in BLACK_HOLES],
            "stations": [{
                "id": s.id, "name": s.name, "parent_id": s.parent_id, "orbit_radius": s.orbit_radius,
                "dock_radius": s.dock_radius, "safe_rel_speed": s.safe_rel_speed,
                "refuel_frac": s.refuel_frac} for s in STATIONS],
            "launch": {"pad_pos": [0.0, 0.0], "tower_offset": [-26.0, 0.0], "tower_height": 70.0},
            "destination": {
                "planet_id": PLANETS[dest].id, "pad_angle": PAD_ANGLE, "pad_half_width": PAD_HALF_WIDTH,
                "safe_vx": SAFE_VX, "safe_vy": SAFE_VY, "max_tilt_deg": MAX_TILT_DEG,
                "approach_radius": APPROACH_RADIUS},
            "rocket": {"length": ROCKET_LENGTH, "radius": ROCKET_RADIUS, "fuel_max": FUEL_MAX,
                       "hull_max": HULL_MAX, "thrust_max": THRUST_MAX},
            "meteoroid_count": METEOROID_COUNT, "meteoroid_radius": list(METEOROID_RADIUS),
            "dust": {"per_hole": DUST_PER_HOLE},
        },
        "physika": {"modules": (physika_manifest or {}).get("modules", [])},
    }
