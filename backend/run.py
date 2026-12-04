"""PyInstaller entry point for the packaged Lovely Tech POS backend.

Development still uses ``uvicorn app.main:app`` directly; this file exists so a
frozen executable can start the same ASGI app with the bundle's own Alembic
configuration and a deployment ``.env`` outside the read-only bundle.

Alembic's ``script_location = alembic`` is relative to the current working
directory, so when frozen we ``chdir`` into ``sys._MEIPASS`` (the onedir
``_internal`` folder) where ``alembic.ini`` and the ``alembic/`` tree are
bundled. ``app.core.config`` resolves ``.env`` from an absolute
``LTPOS_ENV_FILE`` first, so the working-directory change cannot silently pick
up the wrong database (the 17b/17c incidents).
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

# When frozen, sys._MEIPASS is the extracted bundle directory (PyInstaller 6
# onedir: ``dist/lovely-tech-backend/_internal``).
if getattr(sys, "frozen", False):
    BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    os.chdir(BASE_DIR)
else:
    BASE_DIR = Path(__file__).resolve().parent

# Deployment .env lives beside the install (ProgramData by default). Fall back
# to a .env shipped next to the bundle for development-style runs. An explicit
# LTPOS_ENV_FILE from the service manager always wins.
_env_candidates = [
    Path(os.environ.get("LTPOS_INSTALL_DIR", r"C:\ProgramData\LovelyTechPOS")) / ".env",
    BASE_DIR / ".env",
]
for _candidate in _env_candidates:
    if _candidate.is_file():
        os.environ.setdefault("LTPOS_ENV_FILE", str(_candidate))
        break

import uvicorn  # noqa: E402  (must come after the cwd/env setup)

from app.core.config import settings  # noqa: E402
from app.main import app  # noqa: E402


def main() -> None:
    uvicorn.run(
        app,
        host=os.environ.get("LTPOS_HOST", settings.api_host),
        port=int(os.environ.get("LTPOS_PORT", settings.api_port or 8000)),
        log_config=None,  # JSON logging is configured inside app.main
        access_log=False,  # RequestContextMiddleware logs access
    )


if __name__ == "__main__":
    main()
