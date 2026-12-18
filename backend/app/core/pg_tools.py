"""Locate the PostgreSQL command-line tools shipped with the desktop install.

Chunk 42 — the NSIS installer places a portable PostgreSQL cluster under
``<install>\\pgsql``.  The backup/restore drill used to look only at ``PATH``,
so a packaged install failed unless an operator edited the system PATH
manually.  Chunk 13c also detects the bundled folder relative to the running
frozen executable and falls back to the regular Windows PostgreSQL install
directory when the portable copy is absent.
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

BUNDLED_PG_BIN = Path(r"C:\Program Files\Lovely Tech POS\pgsql\bin")

# Standard Windows PostgreSQL installer locations, searched only after the
# bundled copy and PATH.  Tests can monkeypatch this tuple.
SYSTEM_PG_ROOTS = (
    Path(r"C:\Program Files\PostgreSQL"),
    Path(r"C:\Program Files (x86)\PostgreSQL"),
)


def _dedupe(paths: list[Path]) -> list[Path]:
    out: list[Path] = []
    seen: set[str] = set()
    for path in paths:
        key = os.path.normcase(str(path))
        if key in seen:
            continue
        seen.add(key)
        out.append(path)
    return out


def _executable_bundled_dirs() -> list[Path]:
    """Bundled ``pgsql/bin`` relative to the running executable (frozen EXE).

    The desktop app ships ``<install>/backend/lovely-tech-backend.exe`` and
    ``<install>/pgsql/bin``; supporting the direct parent too keeps dev/test
    stubs simple.
    """
    dirs: list[Path] = []
    executable = getattr(sys, "executable", "") or ""
    if executable:
        parent = Path(executable).parent
        dirs.append(parent / "pgsql" / "bin")
        dirs.append(parent.parent / "pgsql" / "bin")
    app_dir = os.environ.get("LTPOS_APP_DIR")
    if app_dir and app_dir.strip():
        dirs.append(Path(app_dir.strip()) / "pgsql" / "bin")
    # Source checkout: backend/pgsql/bin (portable PostgreSQL for development).
    dirs.append(Path(__file__).resolve().parents[2] / "pgsql" / "bin")
    return dirs


def bundled_pg_dirs() -> list[Path]:
    """Candidate bundled/portable ``bin`` folders, highest priority first."""
    dirs: list[Path] = []
    configured = os.environ.get("LTPOS_PG_BIN")
    if configured and configured.strip():
        dirs.append(Path(configured.strip()))
    dirs.extend(_executable_bundled_dirs())
    dirs.append(BUNDLED_PG_BIN)
    return _dedupe(dirs)


def system_pg_dirs() -> list[Path]:
    """Existing standard Windows PostgreSQL ``bin`` folders, newest first."""
    found: list[tuple[int, Path]] = []
    for root in SYSTEM_PG_ROOTS:
        try:
            version_dirs = [p for p in root.glob("*") if p.is_dir()]
        except OSError:
            continue
        for version_dir in version_dirs:
            bin_dir = version_dir / "bin"
            if not bin_dir.is_dir():
                continue
            try:
                major = int(version_dir.name.split("-")[0].split(".")[0])
            except (TypeError, ValueError):
                major = -1
            found.append((major, bin_dir))
    found.sort(key=lambda item: (item[0], str(item[1])), reverse=True)
    return [bin_dir for _, bin_dir in found]


def searched_pg_locations() -> list[str]:
    """Human-readable list of every location searched for PostgreSQL tools."""
    locations = [str(path) for path in bundled_pg_dirs()]
    locations.append("PATH")
    system_dirs = system_pg_dirs()
    if system_dirs:
        locations.extend(str(path) for path in system_dirs)
    else:
        locations.extend(str(root / "*" / "bin") for root in SYSTEM_PG_ROOTS)
    out: list[str] = []
    seen: set[str] = set()
    for location in locations:
        key = os.path.normcase(location)
        if key in seen:
            continue
        seen.add(key)
        out.append(location)
    return out


def find_pg_tool(name: str, *, explicit: str | None = None) -> str | None:
    """Return an executable path for ``name`` (pg_dump/psql/... or full path).

    Search order: an explicit non-bare path, the bundled ``pgsql/bin`` folders,
    then ``shutil.which`` on the system PATH, then the standard Windows
    PostgreSQL install directories.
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
    on_path = shutil.which(name)
    if on_path:
        return on_path
    for directory in system_pg_dirs():
        for filename in (name, f"{name}.exe", f"{name}.cmd", f"{name}.bat"):
            candidate = directory / filename
            if candidate.is_file():
                return str(candidate)
    return None
