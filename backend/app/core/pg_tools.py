"""Locate the PostgreSQL command-line tools shipped with the desktop install.

Chunk 42 — the NSIS installer places a portable PostgreSQL cluster under
``C:\\Program Files\\Lovely Tech POS\\pgsql``.  The backup/restore drill used to
look only at ``PATH``, so a packaged install failed unless an operator edited
the system PATH manually.  The bundled folder is now searched first, then the
normal PATH lookup is used for developer machines / server installs.
"""
from __future__ import annotations

import os
import shutil
from pathlib import Path

BUNDLED_PG_BIN = Path(r"C:\Program Files\Lovely Tech POS\pgsql\bin")


def bundled_pg_dirs() -> list[Path]:
    dirs: list[Path] = []
    configured = os.environ.get("LTPOS_PG_BIN")
    if configured and configured.strip():
        dirs.append(Path(configured.strip()))
    dirs.append(BUNDLED_PG_BIN)
    return dirs


def find_pg_tool(name: str, *, explicit: str | None = None) -> str | None:
    """Return an executable path for ``name`` (pg_dump/psql/... or full path).

    Search order: an explicit non-bare path, the bundled ``pgsql/bin`` folder,
    then ``shutil.which`` on the system PATH.
    """
    if explicit and explicit.strip() and explicit.strip() != name:
        raw = Path(explicit.strip())
        if raw.is_file():
            return str(raw)
    for directory in bundled_pg_dirs():
        for filename in (name, f"{name}.exe", f"{name}.cmd", f"{name}.bat"):
            candidate = directory / filename
            if candidate.is_file():
                return str(candidate)
    return shutil.which(name)
