"""Background runner for the differentiable Nav-Oracle (physics/nav_oracle.phyk).

The 60 Hz loop never waits on it: `request()` hands a snapshot to a daemon thread that runs Physika's
oracle_step() (one `grad` descent step per call) a few dozen times, publishing loss, trajectory
and latency after every iteration. `snapshot()` is a cheap, lock-protected copy for the frame builder.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field

import numpy as np
import torch

from . import world as W
from .physics import PhysikaWorld, _t

ITERATIONS = 40
LR_START, LR_END = 0.45, 0.04
W_FUEL = 0.35
HISTORY = 60


@dataclass
class OracleSnapshot:
    state: str = "idle"                     # idle | running | ready
    mode: str = "escape"
    iter: int = 0
    loss: float = 0.0
    loss_history: list = field(default_factory=list)
    latency_ms: float = 0.0
    path: list = field(default_factory=list)
    goal: list = field(default_factory=lambda: [0.0, 0.0])
    fuel_cost: float = 0.0


class NavOracle:
    def __init__(self, world: PhysikaWorld):
        self.w = world
        self._lock = threading.Lock()
        self._snap = OracleSnapshot()
        self._request: dict | None = None
        self._cancel = threading.Event()
        self._wake = threading.Event()
        self._stop = False
        self._u: torch.Tensor | None = None
        self._thread = threading.Thread(target=self._run, name="nav-oracle", daemon=True)
        self._thread.start()

    # ---------------------------------------------------------------- public API (any thread)
    def request(self, pos, vel, goal, mode: str) -> None:
        with self._lock:
            self._request = {"pos": np.array(pos, dtype=np.float64), "vel": np.array(vel, dtype=np.float64),
                             "goal": np.array(goal, dtype=np.float64), "mode": mode}
            if self._snap.state == "idle":
                self._snap = OracleSnapshot(state="running", mode=mode, goal=list(map(float, goal)))
        self._cancel.set()          # abort a stale solve at the next iteration boundary
        self._wake.set()

    def clear(self) -> None:
        with self._lock:
            self._request = None
            self._snap = OracleSnapshot()
            self._u = None
        self._cancel.set()

    def snapshot(self) -> OracleSnapshot:
        with self._lock:
            s = self._snap
            return OracleSnapshot(s.state, s.mode, s.iter, s.loss, list(s.loss_history), s.latency_ms,
                                  list(s.path), list(s.goal), s.fuel_cost)

    def close(self) -> None:
        self._stop = True
        self._cancel.set()
        self._wake.set()

    # ---------------------------------------------------------------- worker thread
    def _args(self, pos, vel):
        w = self.w
        return (_t(pos), _t(vel), w.p_pos, w.p_mass, w.p_rad, w.p_grav_rad, w.b_pos, w.b_mass,
                w.b_grav_rad, w.b_kill_rad)

    def _run(self) -> None:
        o = self.w.oracle
        while not self._stop:
            self._wake.wait(0.25)
            self._wake.clear()
            with self._lock:
                req, self._request = self._request, None
            if req is None:
                continue
            self._cancel.clear()
            pos, vel, goal = req["pos"], req["vel"], _t(req["goal"])
            fresh = self._u is None
            u = o.oracle_init(_t(pos), goal) if fresh else self._u
            wf = _t(W_FUEL)
            history = [] if fresh else list(self._snap.loss_history)
            for it in range(ITERATIONS):
                if self._cancel.is_set() or self._stop:
                    break
                t0 = time.perf_counter()
                lr = LR_START + (LR_END - LR_START) * it / (ITERATIONS - 1)
                p, v, *rest = self._args(pos, vel)
                u = o.oracle_step(u, p, v, *rest, goal, wf, _t(lr)).detach()
                loss = float(o.oracle_loss(u, p, v, *rest, goal, wf))
                path = o.oracle_path(u, p, v, self.w.p_pos, self.w.p_mass, self.w.p_grav_rad,
                                     self.w.b_pos, self.w.b_mass, self.w.b_grav_rad).detach().numpy()
                fuel = float(o.oracle_fuel(u))
                dt_ms = (time.perf_counter() - t0) * 1000.0
                history.append(loss)
                with self._lock:
                    self._u = u
                    last = it == ITERATIONS - 1
                    self._snap = OracleSnapshot("ready" if last else "running", req["mode"], it + 1, loss,
                                                history[-HISTORY:], dt_ms,
                                                np.round(path, 1).tolist(), list(map(float, req["goal"])), fuel)
                time.sleep(0.002)                   # yield the GIL to the 60 Hz tick
