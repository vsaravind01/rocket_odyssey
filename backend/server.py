"""FastAPI WebSocket server: runs the Physika simulation at a fixed 60 Hz and streams frames.

    python -m backend.server            # ws://localhost:8765/ws
    python -m backend.server --no-controller

The 60 Hz loop is the only place the simulation advances. The Nav-Oracle solves in its own thread and
the loop just reads its latest published snapshot, so a slow `grad` never delays a frame.
"""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import sys
import time

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from . import world as W
from .haptics import HapticsDriver
from .inputs import Controls, DualSenseInput, InputManager
from .physics import PhysikaWorld, StaleBuildError
from .sim import GameSim

QUEUE_DEPTH = 3


class Game:
    def __init__(self, use_controller: bool = True, seed: int | None = None):
        self.physika = PhysikaWorld()
        self.sim = GameSim(self.physika, seed=seed)
        self.pad = DualSenseInput(enabled=use_controller)
        self.inputs = InputManager(dualsense=self.pad)
        self.haptics = HapticsDriver(self.pad)
        self.clients: set[asyncio.Queue] = set()
        self.init_text = json.dumps(W.init_message(self.physika.manifest), ensure_ascii=False)
        self.frame_ms: list[float] = []
        self.mode = "menu"                    # menu (idle attract) | paused (frozen mid-mission) | play

    def broadcast(self, text: str) -> None:
        for q in list(self.clients):
            if q.full():
                with contextlib.suppress(asyncio.QueueEmpty):
                    q.get_nowait()              # slow client: drop the oldest frame, never block the tick
            q.put_nowait(text)

    async def run(self) -> None:
        dt = W.DT
        next_t = time.perf_counter()
        while True:
            t0 = time.perf_counter()
            controls = self.inputs.update(dt)
            for action in controls.nav:
                self.broadcast(json.dumps({"type": "pad", "action": action}, separators=(",", ":")))
            if self.mode == "paused":
                pass                              # frozen mid-mission: nothing advances, the last frame stays on screen
            else:
                if self.mode == "menu":
                    controls = Controls(device=controls.device, connected=controls.connected)   # idle attract mode
                frame = self.sim.step(controls)
                self.haptics.update(frame, t0)
                if any(e["type"] == "restart" for e in frame["events"]):
                    self.broadcast(self.init_text)
                self.broadcast(json.dumps(frame, separators=(",", ":"), ensure_ascii=False))
            self.frame_ms.append((time.perf_counter() - t0) * 1000.0)
            del self.frame_ms[:-600]
            next_t += dt
            delay = next_t - time.perf_counter()
            if delay < -5 * dt:                  # fell far behind (e.g. laptop sleep): resync, don't spiral
                next_t = time.perf_counter()
                delay = 0.0
            await asyncio.sleep(max(0.0, delay))

    def handle_message(self, msg: dict) -> str | None:
        kind = msg.get("type")
        if kind == "keys":
            self.inputs.keyboard.set_keys(msg.get("keys", {}))
        elif kind == "restart":
            self.inputs.keyboard.request_restart()
        elif kind == "hello":
            return self.init_text
        elif kind == "settings":
            self.sim.demo = bool(msg.get("demo", False))
        elif kind == "menu":
            # menu opened: freeze a mission in progress, otherwise keep the idle attract scene running
            live = self.sim.lifted_off and self.sim.outcome is None
            self.mode = "paused" if live else "menu"
            self.inputs.keyboard.reset()
            if live:
                self.haptics.release()           # a frozen mission must not leave the pad rumbling
        elif kind == "start":
            if "demo" in msg:
                self.sim.demo = bool(msg["demo"])
            if msg.get("restart", True) or self.mode == "menu":
                self.inputs.keyboard.request_restart()
            self.inputs.keyboard.reset()
            self.mode = "play"
        return None

    def shutdown(self) -> None:
        self.haptics.release()
        self.pad.close()
        self.sim.close()


def create_app(use_controller: bool = True, seed: int | None = None) -> FastAPI:
    game = Game(use_controller, seed)

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI):
        task = asyncio.create_task(game.run())
        yield
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        game.shutdown()

    app = FastAPI(title="Rocket Odyssey backend", lifespan=lifespan)
    app.state.game = game

    @app.get("/health")
    def health():
        ms = game.frame_ms or [0.0]
        return {"ok": True, "tick": game.sim.tick, "dualsense": game.pad.connected, "mode": game.mode, "demo": game.sim.demo, "dualsense_error": game.pad.error,
                "frame_ms_mean": round(sum(ms) / len(ms), 3), "frame_ms_max": round(max(ms), 3)}

    @app.websocket("/ws")
    async def ws(socket: WebSocket):
        await socket.accept()
        queue: asyncio.Queue = asyncio.Queue(maxsize=QUEUE_DEPTH)
        await socket.send_text(game.init_text)
        if game.mode == "paused" and game.sim.last:      # frozen mission: no frames are flowing, so give the new client one
            await socket.send_text(json.dumps(game.sim.last, separators=(",", ":"), ensure_ascii=False))
        game.clients.add(queue)

        async def sender():
            while True:
                await socket.send_text(await queue.get())

        send_task = asyncio.create_task(sender())
        try:
            while True:
                msg = json.loads(await socket.receive_text())
                reply = game.handle_message(msg)
                if reply:
                    await socket.send_text(reply)
        except (WebSocketDisconnect, json.JSONDecodeError, RuntimeError):
            pass
        finally:
            game.clients.discard(queue)
            send_task.cancel()

    return app


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-controller", action="store_true", help="skip DualSense detection (keyboard only)")
    ap.add_argument("--seed", type=int, default=None, help="fixed RNG seed for meteoroids/dust")
    args = ap.parse_args()
    try:
        app = create_app(not args.no_controller, args.seed)
    except StaleBuildError as exc:
        sys.exit(f"{exc}")
    game: Game = app.state.game
    if game.pad.connected:
        print("DualSense: connected")
    else:
        why = f" ({game.pad.error})" if game.pad.error else ""
        print(f"DualSense: not available{why}; keyboard fallback active")
    print(f"Rocket Odyssey backend: ws://{args.host}:{args.port}/ws  (60 Hz Physika simulation)")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
