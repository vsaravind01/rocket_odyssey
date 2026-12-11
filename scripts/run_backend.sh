#!/usr/bin/env bash
# Start the Rocket Odyssey backend (ws://localhost:8765/ws). On macOS the HIDAPI dylib from Homebrew
# must be on the loader path for pydualsense; without it the game falls back to the keyboard.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -d .venv ]; then source .venv/bin/activate; fi
if [ "$(uname)" = "Darwin" ] && command -v brew >/dev/null 2>&1 && brew --prefix hidapi >/dev/null 2>&1; then
  export DYLD_FALLBACK_LIBRARY_PATH="$(brew --prefix hidapi)/lib${DYLD_FALLBACK_LIBRARY_PATH:+:$DYLD_FALLBACK_LIBRARY_PATH}"
fi
python scripts/compile_physika.py --check >/dev/null || python scripts/compile_physika.py
exec python -m backend.server "$@"
