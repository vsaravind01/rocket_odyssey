"""Controller input: DualSense via pydualsense, with a mandatory keyboard fallback.

The browser sends raw key booleans over the WebSocket; KeyboardInput ramps them into analog
throttle/steer so the keyboard feels like a trigger and a stick. DualSenseInput reads R2 (throttle),
the left stick X (steer) and L1 (Nav-Oracle). If no controller can be opened the game simply uses the
keyboard; pydualsense is imported lazily so a missing hidapi never breaks start-up.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field


@dataclass
class Controls:
    throttle: float = 0.0
    steer: float = 0.0          # -1 (left / nose CCW) .. +1 (right / nose CW)
    l1: bool = False
    r1: bool = False            # demo-mode instant refuel (DualSense R1 / keyboard F)
    restart: bool = False
    nav: list = field(default_factory=list)   # one-shot menu actions from the pad: up/down/confirm/back/menu
    device: str = "keyboard"
    connected: bool = False


def _approach(value: float, target: float, rate: float, dt: float) -> float:
    step = rate * dt
    if value < target:
        return min(target, value + step)
    return max(target, value - step)


class KeyboardInput:
    """Raw booleans -> ramped analog values (throttle attack 1.6/s, release 4.0/s)."""

    THROTTLE_UP, THROTTLE_DOWN = 1.6, 4.0
    STEER_UP, STEER_DOWN = 4.0, 7.0

    def __init__(self):
        self.keys = {"throttle": False, "left": False, "right": False, "l1": False, "r1": False}
        self.throttle = 0.0
        self.steer = 0.0
        self.last_seen = time.monotonic()
        self._restart = False

    def set_keys(self, keys: dict) -> None:
        for name in self.keys:
            if name in keys:
                self.keys[name] = bool(keys[name])
        self.last_seen = time.monotonic()

    def request_restart(self) -> None:
        self._restart = True

    def update(self, dt: float) -> Controls:
        if time.monotonic() - self.last_seen > 2.5:      # client went quiet: release everything
            for name in self.keys:
                self.keys[name] = False
        k = self.keys
        self.throttle = _approach(self.throttle, 1.0 if k["throttle"] else 0.0,
                                  self.THROTTLE_UP if k["throttle"] else self.THROTTLE_DOWN, dt)
        target = (1.0 if k["right"] else 0.0) - (1.0 if k["left"] else 0.0)
        self.steer = _approach(self.steer, target, self.STEER_UP if target else self.STEER_DOWN, dt)
        restart, self._restart = self._restart, False
        return Controls(self.throttle, self.steer, k["l1"], k["r1"], restart, "keyboard", False)

    def reset(self) -> None:
        self.throttle = 0.0
        self.steer = 0.0
        for name in self.keys:
            self.keys[name] = False


class DualSenseInput:
    """pydualsense wrapper. `ds` is None when no controller is available (keyboard takes over)."""

    DEADZONE = 0.08

    def __init__(self, enabled: bool = True, retry_s: float = 3.0):
        self.enabled = enabled
        self.retry_s = retry_s
        self.ds = None
        self.error: str | None = None
        self._last_try = 0.0
        self._lock = threading.Lock()
        self._prev: dict[str, bool] = {}
        if enabled:
            self.try_connect()

    @property
    def connected(self) -> bool:
        return self.ds is not None

    def try_connect(self) -> bool:
        if not self.enabled or self.ds is not None:
            return self.connected
        self._last_try = time.monotonic()
        try:
            from pydualsense import pydualsense      # lazy: needs the native hidapi library
            ds = pydualsense()
            ds.init()
            self.ds = ds
            self.error = None
        except Exception as exc:                     # no controller / no hidapi / permissions
            self.ds = None
            self.error = f"{type(exc).__name__}: {exc}"
        return self.connected

    def maybe_reconnect(self) -> None:
        if self.enabled and self.ds is None and time.monotonic() - self._last_try > self.retry_s:
            self.try_connect()

    def poll(self) -> Controls | None:
        ds = self.ds
        if ds is None:
            self.maybe_reconnect()
            return None
        try:
            st = ds.state
            lx = st.LX / 127.0
            if abs(lx) < self.DEADZONE:
                lx = 0.0
            ly = st.LY / 127.0                       # raw HID axis: pushing the stick down gives positive values
            now = {"up": bool(getattr(st, "DpadUp", False)) or ly < -0.6,
                   "down": bool(getattr(st, "DpadDown", False)) or ly > 0.6,
                   "confirm": bool(getattr(st, "cross", False)),
                   "back": bool(getattr(st, "circle", False)),
                   "menu": bool(getattr(st, "options", False))}
            nav = [k for k, v in now.items() if v and not self._prev.get(k, False)]    # rising edges only
            self._prev = now
            restart = False
            return Controls(throttle=max(0.0, min(1.0, st.R2_value / 255.0)), steer=max(-1.0, min(1.0, lx)),
                            l1=bool(st.L1), r1=bool(st.R1), restart=restart, nav=nav, device="dualsense", connected=True)
        except Exception as exc:                     # controller unplugged mid-game
            self.error = f"{type(exc).__name__}: {exc}"
            self.close()
            return None

    def close(self) -> None:
        ds, self.ds = self.ds, None
        if ds is not None:
            try:
                ds.close()
            except Exception:
                pass


@dataclass
class InputManager:
    keyboard: KeyboardInput = field(default_factory=KeyboardInput)
    dualsense: DualSenseInput | None = None

    def update(self, dt: float) -> Controls:
        kb = self.keyboard.update(dt)
        if self.dualsense is not None:
            pad = self.dualsense.poll()
            if pad is not None:
                pad.restart = pad.restart or kb.restart
                pad.r1 = pad.r1 or kb.r1
                return pad
        return kb
