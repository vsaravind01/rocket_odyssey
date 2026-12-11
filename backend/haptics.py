"""DualSense haptics: adaptive R2 resistance, rumble, lightbar.

`compute_effects` is a pure function of the latest frame so it can be unit-tested without hardware;
`HapticsDriver.apply` pushes the result to pydualsense (no-op when no controller is connected).
"""
from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass
class Effects:
    trigger_start: int = 40       # R2 resistance start (0-255)
    trigger_force: int = 60       # R2 resistance strength (0-255)
    left_motor: int = 0
    right_motor: int = 0
    lightbar: tuple[int, int, int] = (0, 40, 90)
    mode: str = "rigid"           # rigid | pulse (low fuel)


GRAVITY_REF = 9.0                 # net gravitational pull (u/s^2) that maps to full R2 resistance
GRAVITY_RED = 6.0                 # pull (about Earth's surface) at which the lightbar is fully red
IMPACT_S = 0.5                    # length of the red flash + thump after hitting something
LOW_FUEL_WARN = 0.20              # fuel fraction where the red low-fuel blink starts
BLINK_SLOW_HZ, BLINK_FAST_HZ = 1.0, 8.0     # blink rate at 20% fuel .. at an empty tank
GREEN, YELLOW, RED = (0, 255, 40), (255, 210, 0), (255, 0, 0)


def _clamp(x, lo=0.0, hi=1.0):
    return max(lo, min(hi, x))


def _mix(a, b, k):
    return tuple(int(round(a[i] + (b[i] - a[i]) * k)) for i in range(3))


def gravity_color(g: float) -> tuple[int, int, int]:
    """Lightbar colour from the net gravitational pull: green (none) -> yellow -> red (strong)."""
    t = math.sqrt(_clamp(g / GRAVITY_RED))        # 1/r^2 falls off fast, so spread the low end out
    return _mix(GREEN, YELLOW, t * 2.0) if t < 0.5 else _mix(YELLOW, RED, (t - 0.5) * 2.0)


def blink_hz(fuel_frac: float) -> float:
    """Low-fuel blink rate: BLINK_SLOW_HZ at the warning threshold rising linearly to BLINK_FAST_HZ at empty."""
    k = _clamp(1.0 - fuel_frac / LOW_FUEL_WARN)
    return BLINK_SLOW_HZ + (BLINK_FAST_HZ - BLINK_SLOW_HZ) * k


def compute_effects(frame: dict, now: float, flashes: dict | None = None) -> Effects:
    """`flashes` carries one-shot timers ({'dock': t_end, 'crash': t_end}) and, from the driver, the
    continuous low-fuel blink phase in cycles ('blink_phase'); without it the phase is derived from `now`."""
    flashes = flashes or {}
    r, f = frame["rocket"], frame["forces"]
    pull_b = max(frame["pull"]["black_holes"] or [0.0])
    thrust = r["thrust"]
    fx = Effects()

    # R2 resistance scales with the net gravitational pull acting on the rocket.
    resist = _clamp(f["gravity_mag"] / GRAVITY_REF)
    fx.trigger_force = int(30 + 200 * resist)
    fx.trigger_start = int(30 + 40 * (1.0 - resist))

    # Rumble is proportional to the throttle actually applied: the heavy motor carries the engine's
    # low-frequency thrum, the light motor its high-frequency buzz. Zero thrust means no engine rumble.
    fx.left_motor = int(round(235 * thrust))
    fx.right_motor = int(round(150 * thrust))
    over = frame["outcome"] in ("crashed", "destroyed", "swallowed", "landed")
    if over:                                   # mission over: no engine thrum, no black-hole wobble, no resistance
        fx.left_motor = fx.right_motor = 0
        fx.trigger_force, fx.trigger_start = 0, 0
    if pull_b > 0.0 and not over:              # tidal wobble near a black hole, independent of the engine
        wob = 0.5 + 0.5 * math.sin(now * (6.0 + 14.0 * pull_b))
        fx.left_motor = max(fx.left_motor, int((30 + 200 * pull_b) * (0.6 + 0.4 * wob)))
        fx.right_motor = max(fx.right_motor, int(20 + 160 * pull_b * wob))

    # Lightbar: gravity-driven green -> yellow -> red; red blink (faster as the tank empties) when low on fuel.
    color = gravity_color(f["gravity_mag"])
    low = r["fuel_frac"] < LOW_FUEL_WARN and not frame["outcome"]
    if low:
        fx.mode = "pulse"
        phase = flashes.get("blink_phase", now * blink_hz(r["fuel_frac"]))
        on = (phase % 1.0) < 0.5
        color = RED if on else (0, 0, 0)
        if on and r["fuel"] > 0.0:
            fx.right_motor = max(fx.right_motor, 90)
    if flashes.get("dock", 0.0) > now:
        color = (0, 255, 255)
        fx.right_motor = max(fx.right_motor, 200)
        fx.trigger_force = 255
    if frame["outcome"] in ("crashed", "destroyed", "swallowed"):
        color = (255, 0, 0)                    # stays red once the ship is lost
    imp_end, imp_k = flashes.get("impact", (0.0, 0.0))
    if imp_end > now:                          # impact: red flash + a hard thump that decays over its window
        decay = min(1.0, (imp_end - now) / IMPACT_S)
        color = (255, 0, 0)
        fx.left_motor = max(fx.left_motor, int(255 * imp_k * decay))
        fx.right_motor = max(fx.right_motor, int(255 * imp_k * min(1.0, decay * 1.3)))
        fx.trigger_force = max(fx.trigger_force, int(255 * imp_k * decay))
    fx.lightbar = color
    return fx


class HapticsDriver:
    def __init__(self, dualsense_input=None):
        self.input = dualsense_input
        self.flashes: dict[str, float] = {}
        self.last: Effects | None = None
        self.blink_phase = 0.0
        self._last_now: float | None = None

    def on_events(self, events: list, now: float) -> None:
        for e in events:
            if e["type"] in ("dock", "refuel"):
                self.flashes["dock"] = now + 0.45
            elif e["type"] in ("crash", "destroyed", "swallowed"):
                self.flashes["impact"] = (now + 0.8, 1.0)
            elif e["type"] == "meteoroid_hit":
                k = max(0.45, min(1.0, float(e.get("damage", 30)) / 40.0))   # bigger rocks hit harder
                self.flashes["impact"] = (now + IMPACT_S, k)

    def update(self, frame: dict, now: float) -> Effects:
        self.on_events(frame["events"], now)
        dt = 0.0 if self._last_now is None else max(0.0, min(0.1, now - self._last_now))
        self._last_now = now
        self.blink_phase = (self.blink_phase + dt * blink_hz(frame["rocket"]["fuel_frac"])) % 1.0   # continuous: no phase jump when the rate changes
        self.flashes["blink_phase"] = self.blink_phase
        fx = compute_effects(frame, now, self.flashes)
        self.last = fx
        self.apply(fx)
        return fx

    def apply(self, fx: Effects) -> None:
        pad = self.input.ds if self.input is not None else None
        if pad is None:
            return
        try:
            from pydualsense import TriggerModes
            pad.triggerR.setMode(TriggerModes.Rigid)
            pad.triggerR.setForce(0, int(fx.trigger_start))
            pad.triggerR.setForce(1, int(fx.trigger_force))
            pad.setLeftMotor(int(max(0, min(255, fx.left_motor))))
            pad.setRightMotor(int(max(0, min(255, fx.right_motor))))
            pad.light.setColorI(*[int(max(0, min(255, c))) for c in fx.lightbar])
        except Exception:
            pass

    def release(self) -> None:
        pad = self.input.ds if self.input is not None else None
        if pad is None:
            return
        try:
            from pydualsense import TriggerModes
            pad.triggerR.setMode(TriggerModes.Off)
            pad.setLeftMotor(0)
            pad.setRightMotor(0)
            pad.light.setColorI(0, 0, 0)
        except Exception:
            pass
